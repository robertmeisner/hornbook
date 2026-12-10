// DH-1231: the read-only Setup view of hb ui. It shows the selected project's harness setup in five parts: the active
// release and its builder; the release record's components with the doctor state; providers and accounts; the model
// mapping, provider profiles and settings; and the roles and delegations in force. It reads only local sources, once per
// page start: `hb doctor --json`, the release record, the manifest, the ledger's hb.json at the pinned revision and the
// task script's `start --json` and `brief --json`. Every field it shows is picked by name from those sources, so a
// credential value never reaches the page: a key is named present or missing, never shown. A source that cannot be read
// is named with its reason. Each part links to the guide section that explains it, at the commit the page pinned.
// DH-1370: the view does not wait for `hb doctor`: each doctor place says it is being computed and the page refreshes
// itself until the doctor read settles. DH-1415: the page starts every read when it starts, and the view answers once the
// release record, the manifest and hb.json are read; `start`, `brief` and doctor places say they are being computed until
// they settle. A successful doctor result is kept in the project's state folder and reused after a restart while the
// release, the lock file and the pinned component versions are unchanged and the result is at most 15 minutes old.
// DH-1600: the Release part's Updates on GitHub row is read from the update checker's cache file on every render
// (src/ui-update-check.mjs); a render never starts the check.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fastLaneSettings } from '../components/backlog/lib/fast-lane.mjs';
import { PARALLEL_DEFAULTS } from '../components/backlog/lib/groom.mjs';
import { DEEPSEEK, keyNeeds, onDeepseek } from './models.mjs';
import { lockPath, manifestPath, statePath } from './names.mjs';
import { releasePath } from './project.mjs';
import { errorView } from './ui-backlog.mjs';
import { badge, chip, escapeHtml as esc, howLink } from './ui-components.mjs';
import { addressOf, headingIds, slug } from './ui-documents.mjs';
import { spawnScript, verifyScript } from './ui-reads.mjs';
import { waitingFor } from './ui-shell.mjs';
import { readJson, writeJsonAtomic } from './util.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const DOCTOR_MS = 5 * 60 * 1000;
const DOCTOR_KEEP_MS = 15 * 60 * 1000;
const lastLine = (text) => String(text ?? '').trim().split('\n').at(-1) ?? '';
const oneLine = (e) => lastLine(e?.message ?? e) || 'unreadable';
const plain = (v) => (['string', 'number', 'boolean'].includes(typeof v) ? String(v) : '');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// `hb doctor --json` for the project, in a child process so the page keeps serving. Doctor exits 1 when it finds drift
// and still prints its report, so any exit with a JSON report is a reading. The page's stop signal ends the child.
function readDoctor(project, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HB, 'doctor', '--json', '--project', project.dir], {
      cwd: project.dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: DOCTOR_MS, signal,
      env: { ...process.env, HB_PROJECT: project.dir, HB_ACTOR: '', HB_SESSION: '' },
    });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      try { resolve(JSON.parse(out)); } catch { reject(new Error(lastLine(err) || `hb doctor ${signal ? `was stopped by ${signal}` : `exited ${code}`} with no JSON report`)); }
    });
  });
}

// The ledger's hb.json at the revision the page pinned, read from Git's object store.
function readLedgerSettings(project) {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR']) delete env[name];
  const res = spawnSync('git', ['show', `${project.ledger}:hb.json`], { cwd: project.dir, env, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 24 });
  if (res.error || res.status !== 0) throw new Error(lastLine(res.stderr) || res.error?.message || `git exited ${res.status}`);
  return JSON.parse(res.stdout);
}

// The default readers, with the page's verified task script as `task`; a test passes its own over them.
const SETUP_READERS = {
  doctor: readDoctor,
  release: (project) => readJson(path.join(releasePath(project.dir, project.release), 'release.json')),
  manifest: (project) => readJson(manifestPath(project.dir)),
  settings: readLedgerSettings,
  env: process.env,
  task: (project, args, opts) => { verifyScript(project); return spawnScript(project, args, opts); },
};

async function attempt(label, read) {
  try { return { label, value: await read() }; } catch (e) { return { label, problem: oneLine(e) }; }
}

const DOCTOR = 'hb doctor --json';
const START = 'the task script start --json';
const BRIEF = 'the task script brief --json';

// Only the doctor fields the parts read, each a plain value, so neither the page nor the stored file holds anything
// else doctor reports (its warnings or environment, for example).
const prim = (v) => (['string', 'number', 'boolean'].includes(typeof v) ? v : undefined);
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, prim(obj(o)[k])]));
const ROUTE_FIELDS = ['provider', 'mode', 'reference', 'vendor', 'state', 'detail', 'reset'];
// DH-1562: a stored result of the earlier shape kept routes without their state, so it is read again.
const currentShape = (result) => list(obj(obj(result).profiles).profiles).every((p) => list(obj(p).routes).every((r) => typeof obj(r).state === 'string'));
function doctorFields(report) {
  const d = obj(report), q = obj(d.quota), p = obj(d.profiles);
  return {
    ...pick(d, ['previous']), versions: pick(d.versions, ['hb']),
    components: list(d.components).map((c) => pick(c, ['id', 'installed', 'active', 'authenticated'])),
    quota: { unavailable: Boolean(q.unavailable), rows: list(q.rows).map((r) => pick(r, ['account', 'unknown', 'atLimit', 'usedPercent', 'reset'])) },
    ...(d.profiles && { profiles: { ...pick(p, ['status', 'reason', 'default', 'selectable']), allowed: list(p.allowed).map(prim),
      profiles: list(p.profiles).map((x) => ({ ...pick(x, ['id', 'default']), routes: list(obj(x).routes).map((r) => pick(r, ROUTE_FIELDS)) })) } }),
  };
}

// The stored doctor result's key: a hash of the release id, its record, the lock file and the component versions the
// record pins. Null when the record cannot be read, and then nothing is reused or stored.
function doctorKey(project) {
  try {
    const record = fs.readFileSync(path.join(releasePath(project.dir, project.release), 'release.json'));
    let lock = '';
    try { lock = fs.readFileSync(lockPath(project.dir)); } catch { /* no lock file is a state of its own */ }
    const r = obj(JSON.parse(record));
    const versions = Object.keys(obj(r.components)).map((id) => [id, obj(obj(r.tools)[id]).version ?? obj(obj(r.components)[id]).version]);
    return createHash('sha256').update(JSON.stringify([project.release, versions])).update('\0').update(record).update('\0').update(lock).digest('hex');
  } catch { return null; }
}
const doctorLabel = (at) => `${DOCTOR}, read at ${at}`;

// The doctor entry: a stored result with this key, at most DOCTOR_KEEP_MS old, is used at once; otherwise the read
// starts and is not awaited: `done` is set when it settles, it never rejects, and only a successful read is stored.
function doctorEntry(project, readers, signal, now) {
  const file = statePath(project.dir, 'ui-doctor.json');
  const key = doctorKey(project);
  try {
    const kept = key && readJson(file, null);
    const age = Date.now() - Date.parse(kept?.at);
    if (kept?.key === key && age >= 0 && age <= DOCTOR_KEEP_MS && kept.result && typeof kept.result === 'object' && currentShape(kept.result)) {
      return { done: true, result: { label: doctorLabel(kept.at), value: doctorFields(kept.result) } };
    }
  } catch { /* an unreadable stored result is not used */ }
  const entry = { done: false, at: now };
  entry.settled = attempt(DOCTOR, async () => doctorFields(await readers.doctor(project, { signal }))).then((result) => {
    if (result.value) {
      const at = new Date().toISOString();
      result.label = doctorLabel(at);
      try { if (key) writeJsonAtomic(file, { key, at, result: result.value }); } catch { /* the page still shows the result */ }
    }
    Object.assign(entry, { result, done: true });
  });
  return entry;
}

// Every source, read once per page start (the page starts them when it starts). The doctor, `start` and `brief` reads
// are not awaited: each entry sets `done` when it settles and never rejects. The returned promise waits only for the
// release record, the manifest and the ledger's hb.json. DH-1686: `now`, the page's clock, is each background read's start.
function loadSetup(project, readers, signal, now) {
  project.setupDoctor ??= doctorEntry(project, readers, signal, now);
  if (!project.setupScript) {
    const pinned = ['--ref', project.ledger, '--no-fetch'];
    const entry = { done: false, at: now };
    entry.settled = Promise.all([
      attempt(START, () => readers.task(project, ['start', ...pinned], { signal })),
      attempt(BRIEF, () => readers.task(project, ['brief', ...pinned], { signal })),
    ]).then(([start, brief]) => Object.assign(entry, { start, brief, done: true }));
    project.setupScript = entry;
  }
  project.setup ??= (async () => {
    const [release, manifest, settings] = await Promise.all([
      attempt(`the release record of ${project.release}`, () => readers.release(project)),
      attempt(path.basename(manifestPath(project.dir)), () => readers.manifest(project)),
      attempt(`the ledger's hb.json at ${String(project.ledger).slice(0, 12)}`, () => readers.settings(project)),
    ]);
    return { release, manifest, settings };
  })();
  return project.setup;
}
// A background source as the parts read it: the settled `{ value }` or `{ problem }`, or `pending` while it runs.
// DH-1686: a pending source carries its read's start (`since`) and the request's clock (`now`) for its waiting place.
const doctorSource = (project, now) => (project.setupDoctor.done ? project.setupDoctor.result : { label: DOCTOR, pending: true, since: project.setupDoctor.at, now });
const scriptSource = (project, name, label, now) => (project.setupScript.done ? project.setupScript[name] : { label, pending: true, since: project.setupScript.at, now });

// ---- Guide links -------------------------------------------------------------------------------------------------

const GUIDE = {
  release: [['docs/guide/updating.md', 'Keeping the harness up to date']],
  components: [['docs/guide/customising.md', 'Guards in workflow steps']],
  accounts: [['docs/guide/getting-started.md', 'Reading hb doctor']],
  models: [['docs/guide/models.md', 'Choosing the model for each step']],
  settings: [['docs/guide/models.md', 'Spend limits'], ['docs/guide/models.md', 'Jev mode']],
  roles: [['docs/guide/roles.md', 'Roles and the skill of each role']],
};

// A link to the Documents view's address for a guide heading that exists at the pinned commit; otherwise the file or
// heading the project does not have is named, never linked.
function guideLinks(project, links) {
  const docs = project.docs;
  project.guideIds ??= new Map();
  return links.map(([file, heading]) => {
    if (!docs || docs.error) return `<span class="guide-missing">Guide &ldquo;${esc(heading)}&rdquo;: the committed documents cannot be read${docs?.error ? ` (${esc(docs.error)})` : ''}</span>`;
    if (!project.guideIds.has(file)) {
      try { project.guideIds.set(file, headingIds(docs, file)); } catch (e) { project.guideIds.set(file, { error: oneLine(e) }); }
    }
    const ids = project.guideIds.get(file);
    if (!ids) return `<span class="guide-missing">Guide &ldquo;${esc(heading)}&rdquo;: ${esc(file)} is not in this project's committed documents</span>`;
    if (ids.error) return `<span class="guide-missing">Guide &ldquo;${esc(heading)}&rdquo;: ${esc(file)} cannot be read (${esc(ids.error)})</span>`;
    const id = slug(heading);
    if (!ids.has(id)) return `<span class="guide-missing">Guide &ldquo;${esc(heading)}&rdquo;: ${esc(file)} has no such heading</span>`;
    return `<a class="guide-link" href="${esc(addressOf(project.key, file))}#${esc(encodeURIComponent(id))}">Guide: ${esc(heading)}</a>`;
  }).join('');
}

// ---- Rendering helpers -------------------------------------------------------------------------------------------

const problems = (sources) => {
  const bad = sources.filter((s) => s.problem);
  return bad.length ? `<ul class="source-problems">${bad.map((s) => `<li class="source-problem">${esc(s.label)} cannot be read: ${esc(s.problem)}</li>`).join('')}</ul>` : '';
};
const sourcesLine = (sources) => `<p class="source">Read from ${sources.map((s) => `${esc(s.label)}${s.pending ? ' (being computed)' : ''}`).join(', ')}.</p>`;
const facts = (rows) => `<dl class="facts">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
const table = (head, rows, cls = '') => `<div class="setup-table-wrap${cls ? ` ${cls}` : ''}"><table class="setup-table"><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const SET = 'set in the UI process';
const NOT_SET = 'not set in the UI process';
const TONE = { 'signed in': 'ok', present: 'ok', ready: 'ok', [SET]: 'ok', 'Pi runtime ready': 'ok', 'signed out': 'bad', 'Pi runtime unavailable': 'bad', missing: 'bad', unavailable: 'bad', [NOT_SET]: 'bad' };
const state = (text) => chip(text, `state${TONE[text] ? ` ${TONE[text]}` : ''}`);
const dash = '<span class="none">&mdash;</span>';
const COMPUTING = 'being computed';
const computing = `<span class="none">${COMPUTING}</span>`;
const REFRESH = '<meta http-equiv="refresh" content="5">';
// DH-1686: a place waiting for the health check: the sliding bar, a clock from the doctor read's start and the countdown.
const doctorWait = (doctor) => waitingFor(`hb doctor is ${COMPUTING}`, { since: doctor.since, now: doctor.now, cls: 'note' });
const shown = (v) => (plain(v) && plain(v) !== 'n/a' ? esc(plain(v)) : dash);

function part(project, { id, title, sources, body, wide = false }) {
  return `<section class="setup-part${wide ? ' wide' : ''}" id="${id}" aria-labelledby="${id}-title"><div class="part-head"><h2 id="${id}-title">${esc(title)}</h2>${howLink(project.key, 'setup', title.toLowerCase().replaceAll(' ', '-'))}<div class="guide">${guideLinks(project, GUIDE[id])}</div></div>
${problems(sources)}${body}
${sourcesLine(sources)}</section>`;
}

// ---- The six parts -----------------------------------------------------------------------------------------------

// DH-1600: the "Updates on GitHub" row from the update checker's status, read from its cache file on each render.
const checkedAt = (at) => (Number.isFinite(Date.parse(at)) ? ` <span class="from">checked ${esc(new Date(at).toISOString().slice(0, 16).replace('T', ' '))} UTC</span>` : '');
const external = (href, text) => `<a href="${esc(href)}" rel="noreferrer">${esc(text)}</a>`;
function updatesRow(status) {
  if (status.reason) return `<span class="none">not checked: ${esc(status.reason)}</span>`;
  const { url, entry } = status;
  const r = entry?.result;
  if (!r) return '<span class="none">not checked yet; checks after 15 minutes with no runs in progress</span>';
  if (r.reason) return `${state('unavailable')} ${esc(r.reason)}${checkedAt(entry.checkedAt)}`;
  const parts = [r.release && `release ${external(`${url}/releases/tag/${r.release.tag}`, r.release.version)}`, r.newerSource && `source ${external(`${url}/commit/${r.head}`, String(r.head).slice(0, 12))}`].filter(Boolean);
  return `${parts.length ? `${state('newer')} ${parts.join(' and ')}` : state('current')}${checkedAt(entry.checkedAt)}`;
}

function releasePart(project, { release, doctor, updates }) {
  const r = obj(release.value);
  const v = obj(doctor.value?.versions);
  const rows = [['Active release', esc(project.release)]];
  if (release.value) {
    rows.push(['Release version', shown(r.version)], ['Built by hb', shown(obj(r.builder).version)]);
    if (plain(obj(r.builder).revision)) rows.push(['Builder revision', esc(plain(r.builder.revision))]);
  }
  if (doctor.value) rows.push(['Previous release', shown(doctor.value.previous ?? 'none')], ['hb reading it now', shown(v.hb)]);
  else if (doctor.pending) rows.push(['Previous release', computing], ['hb reading it now', computing]);
  if (updates) rows.push(['Updates on GitHub', updatesRow(updates)]);
  return part(project, { id: 'release', title: 'Release and builder', sources: [release, doctor], body: `${facts(rows)}<p class="note">The pinned versions are shown. Updates on GitHub is checked at most once a day, only while no runs are in progress; the update guide says how to take a newer release.</p>` });
}

// DH-1391: the component's own texts from the release record, each under its label; an older record carries none.
const ABOUT = [['description', 'What it is'], ['rationale', 'Why the harness uses it'], ['effect', 'What it changes']];
const NO_ABOUT = '<span class="none">no description in this release</span>';
// DH-1475: folded behind "About", so each component stays one short row.
function about(c) {
  const texts = ABOUT.some(([k]) => plain(c[k]))
    ? `<dl class="about">${ABOUT.map(([k, label]) => `<dt>${label}</dt><dd>${plain(c[k]) ? esc(plain(c[k])) : NO_ABOUT}</dd>`).join('')}</dl>`
    : `<div class="about">${NO_ABOUT}</div>`;
  return `<details class="about-fold"><summary>About</summary>${texts}</details>`;
}

function componentsPart(project, { release, doctor }) {
  const r = obj(release.value);
  const rows = new Map(list(doctor.value?.components).filter((c) => plain(c?.id)).map((c) => [c.id, c]));
  const unread = doctor.value ? dash : doctor.pending ? computing : '<span class="none">not read</span>';
  const body = release.value
    ? table(['Component', 'Kind', 'Pinned', 'Installed', 'Active and hooks', 'Signed in'], Object.entries(obj(r.components)).map(([id, c]) => {
      const d = rows.get(id);
      const pinned = obj(obj(r.tools)[id]).version ?? obj(c).version;
      return [`<strong>${esc(id)}</strong>${obj(c).enabled === false ? ' <span class="state">disabled</span>' : ''}${about(obj(c))}`, shown(obj(c).kind), `<code>${shown(pinned)}</code>`,
        d ? shown(d.installed) : unread, d ? shown(d.active) : unread, d ? shown(d.authenticated) : unread];
    }), 'tall')
    : '';
  return part(project, { id: 'components', title: 'Components', sources: [release, doctor], body, wide: true });
}

// The sign-in state doctor reports for one account on its archon row ("codex true, claude false (...)").
function signedIn(doctor, account) {
  if (doctor.pending) return COMPUTING;
  if (!doctor.value) return 'unknown';
  const text = plain(list(doctor.value.components).find((c) => c?.id === 'archon')?.authenticated);
  const m = new RegExp(`\\b${account} (true|false)\\b`).exec(text);
  return m ? (m[1] === 'true' ? 'signed in' : 'signed out') : 'unknown';
}

function resetOf(doctor, account) {
  if (doctor.pending) return COMPUTING;
  const row = list(doctor.value?.quota?.rows).find((q) => q?.account === account);
  if (!row || row.unknown) return doctor.value?.quota?.unavailable ? `quota unreadable` : 'no recent limit reading';
  return `${row.atLimit ? 'at its limit' : `${plain(row.usedPercent)}% used`}; resets ${plain(row.reset)}`;
}

function accountsPart(project, { release, manifest, doctor, env }) {
  const r = obj(release.value);
  const agents = list(r.agents).filter((a) => typeof a === 'string');
  const rows = [];
  for (const account of ['claude', 'codex'].filter((a) => agents.includes(a) || !release.value)) {
    rows.push([`<strong>${account}</strong>`, 'account', state(signedIn(doctor, account)), esc(resetOf(doctor, account))]);
  }
  const keys = new Map();
  const need = (name, why) => { if (ENV_NAME.test(name) && !keys.has(name)) keys.set(name, why); };
  for (const [vendor, name] of Object.entries(obj(obj(obj(manifest.value?.providers).pi).keys))) need(plain(name), `pi (${vendor})`);
  // The same needs hb run checks before a launch: each pick's `key` and a set's route key.
  for (const [name, by] of keyNeeds(obj(obj(r.archon).models), obj(r.archon).modelSource)) need(plain(name), `needed by ${plain(by)}`);
  const steps = Object.values(obj(obj(r.archon).models)).flatMap((w) => Object.values(obj(w)));
  if (steps.some((s) => typeof s?.model === 'string' && onDeepseek(s))) need(DEEPSEEK.key, 'the DeepSeek steps');
  for (const p of list(doctor.value?.profiles?.profiles)) for (const route of list(p?.routes)) if (route?.mode === 'api-key') need(plain(route.reference), `profile ${plain(p.id)}`);
  if (doctor.pending) rows.push(['<strong>provider profiles</strong>', 'keys', computing, dash]);
  for (const [name, why] of keys) {
    const value = env[name];
    rows.push([`<strong>${esc(why)}</strong>`, `key <code>${esc(name)}</code>`, state(typeof value === 'string' && value !== '' ? 'present' : 'missing'), dash]);
  }
  const body = rows.length ? table(['Provider', 'Kind', 'State', 'Usage limit'], rows) : '<p class="empty">The release names no provider account or key.</p>';
  return part(project, { id: 'accounts', title: 'Providers and accounts', sources: [release, manifest, doctor, { label: 'the page environment (names only)' }], body: body + authentication(manifest, doctor, env) });
}

// DH-1565: one route's readiness, which both its row and the fallback line read. An API key is read from the UI process
// itself, as the key rows above are, since a stored doctor result may come from a process with another environment.
function readiness(r, env) {
  if (r.mode === 'api-key') return typeof env[r.reference] === 'string' && env[r.reference] !== '' ? 'ready' : 'unavailable';
  return r.state === 'ready' || r.state === 'unavailable' ? r.state : 'unverified';
}
const READY_TEXT = {
  'api-key': { ready: SET, unavailable: NOT_SET },
  keyless: { ready: 'Pi runtime ready', unavailable: 'Pi runtime unavailable', unverified: 'Pi runtime unknown' },
  cli: { ready: 'signed in', unavailable: 'signed out', unverified: 'unknown' },
};

// DH-1562: one route of a profile as its type, its reference and its readiness.
function routeCells(r, env) {
  const notes = [];
  const kind = r.mode === 'api-key' || r.mode === 'keyless' ? r.mode : 'cli';
  const ready = READY_TEXT[kind][readiness(r, env)];
  const type = { 'api-key': 'API key', keyless: 'Keyless', cli: 'CLI sign-in' }[kind];
  if (kind === 'api-key' && r.provider === 'pi') notes.push('Pi runtime not probed');
  if (kind === 'cli' && plain(r.detail) && r.detail !== ready) notes.push(plain(r.detail));
  if (plain(r.reset)) notes.push(`resets ${plain(r.reset)}`);
  const by = [r.provider, r.vendor].map(plain).filter(Boolean).join(' ');
  return [`<span class="type">${type}</span>${by ? ` <span class="none sub">${esc(by)}</span>` : ''}`, `<code class="route-ref">${esc(plain(r.reference))}</code>`,
    `${state(ready)}${notes.length ? ` <span class="none sub">${esc(notes.join('; '))}</span>` : ''}`];
}

// DH-1565: the first profile after the roster's default whose routes are all ready, none held by a quota reset after
// `now` and none on an account (mode and reference) of the default; each profile passed over before it, with its reason.
// Null for a roster fresh runs cannot select. Advice only: nothing selects or starts the profile.
export function nextFallback(profiles, { env = {}, now } = {}) {
  const p = obj(profiles);
  if (p.status !== 'ok' || p.selectable !== true) return null;
  const all = list(p.profiles).map(obj);
  const at = all.findIndex((x) => x.id === p.default);
  const account = (r) => `${plain(r.mode)}\0${plain(r.reference)}`;
  const taken = new Set(at < 0 ? [] : list(all[at].routes).map((r) => account(obj(r))));
  const skipped = [];
  for (const x of all.slice(at + 1)) {
    const routes = list(x.routes).map(obj);
    const states = routes.map((r) => readiness(r, env));
    const held = routes.find((r) => Date.parse(plain(r.reset)) > now);
    const reason = !routes.length ? 'no account route'
      : states.includes('unavailable') ? 'unavailable'
        : states.includes('unverified') ? 'unverified'
          : held ? `held until ${plain(held.reset)}`
            : routes.some((r) => taken.has(account(r))) ? 'same account as the default' : null;
    if (!reason) return { profile: plain(x.id), skipped };
    skipped.push({ id: plain(x.id), reason });
  }
  return { profile: null, skipped };
}

// DH-1565: the fallback line under the authentication table, for a roster fresh runs can select.
function fallbackLine(next) {
  if (!next) return '';
  const id = next.profile && esc(next.profile);
  const skipped = next.skipped.length ? `<p class="note">Skipped: ${next.skipped.map((s) => `${esc(s.id)} (${esc(s.reason)})`).join(', ')}.</p>` : '';
  return `<p class="note">Next ready fallback: ${id ? `${id}. Nothing switches to it by itself; a run uses it only when started with --profile ${id}.` : 'none.'}</p>${skipped}`;
}

// The Workflow authentication block: each profile route of the active release, what a fresh run takes, and the manifest's
// profiles the release does not hold. It never names a value, a token or an account identity.
function authentication(manifest, doctor, env) {
  const head = '<h3>Workflow authentication</h3>';
  if (doctor.pending) return `${head}${doctorWait(doctor)}`;
  if (!doctor.value) return '';
  const p = doctor.value.profiles;
  const conventional = 'the accounts and keys above.';
  if (p?.status === 'unavailable') return `${head}<p class="source-problem">Provider profiles unavailable: ${esc(plain(p.reason))}</p>`;
  const policy = obj(obj(manifest.value).providerProfiles);
  const allowed = new Set(list(p?.allowed).map(plain));
  const outside = [...new Set([...Object.keys(obj(policy.profiles)), ...list(policy.allowed).map(plain)])].filter((id) => id && !allowed.has(id));
  const extra = outside.length ? `<p class="note">In the manifest, not in the active release: ${outside.map((id) => `<code>${esc(id)}</code>`).join(', ')}.</p>` : '';
  if (!p) return `${head}<p class="note">No provider profile roster: runs use the conventional route, ${conventional}</p>${extra}`;
  const rows = list(p.profiles).flatMap((x) => {
    const id = `<strong class="profile">${esc(plain(x?.id))}</strong>${p.selectable && x?.default === true ? ` ${chip('Default for fresh runs', 'state ok')}` : ''}`;
    const routes = list(x?.routes).map((r) => [id, ...routeCells(obj(r), env)]);
    return routes.length ? routes : [[id, dash, dash, '<span class="none">no account route</span>']];
  });
  return head + (p.selectable ? '' : `<p class="note">This release's profiles are a roster only: fresh runs use the conventional route, ${conventional}</p>`)
    + (rows.length ? table(['Profile', 'Type', 'Reference', 'Readiness'], rows, 'auth') : '<p class="empty">The release lists no profile.</p>')
    + fallbackLine(nextFallback(p, { env, now: Date.now() }))
    + `<p class="note">A key's presence in the UI process is configuration only; it does not prove API access.</p>${extra}`;
}

function modelsPart(project, { release, doctor }) {
  const archon = obj(obj(release.value).archon);
  let body = '';
  if (release.value) {
    body += facts([['Model source', shown(archon.modelSource ?? 'default profile')], ['Default', `${shown(archon.provider)} ${shown(archon.model)} ${shown(archon.effort)}`]]);
    const steps = Object.entries(obj(archon.models)).flatMap(([wf, s]) => Object.entries(obj(s)).map(([step, pick]) => [esc(wf), `<strong>${esc(step)}</strong>`, shown(obj(pick).provider), `<code>${shown(obj(pick).model)}</code>`, shown(obj(pick).effort)]));
    body += `<h3>Step mapping</h3>${steps.length ? table(['Workflow', 'Step', 'Provider', 'Model', 'Effort'], steps, 'tall') : '<p class="empty">The release maps no step.</p>'}`;
  }
  const profiles = doctor.value?.profiles;
  if (doctor.pending) body += `<h3>Provider profiles</h3>${doctorWait(doctor)}`;
  if (profiles) {
    body += '<h3>Provider profiles</h3>';
    body += profiles.status === 'ok'
      ? `<p>Allowed: ${list(profiles.allowed).map((id) => `<span class="state">${esc(plain(id))}${id === profiles.default ? ' (default)' : ''}</span>`).join(' ') || 'none'}${profiles.selectable ? '; a run may select one' : ''}.</p>`
      : `<p class="source-problem">Provider profiles unavailable: ${esc(plain(profiles.reason))}</p>`;
  }
  return part(project, { id: 'models', title: 'Models', sources: [release, doctor], body });
}

function settingsPart(project, { manifest, settings, brief }) {
  const m = obj(manifest.value);
  const hb = settings.value ? obj(settings.value) : null;
  const rows = [];
  const from = (src) => `<span class="from">${esc(src.label)}</span>`;
  if (manifest.value) {
    rows.push(['Jev mode', m.jev === undefined ? 'not set' : m.jev ? 'on' : 'off', from(manifest)]);
    rows.push(['Model set', plain(m.modelSet) || 'not set', from(manifest)]);
    const limits = Object.entries(obj(m.limits));
    if (limits.length) for (const [k, val] of limits) rows.push([`Spend limit ${k}`, plain(val), from(manifest)]);
    else rows.push(['Spend limits', 'not set; the defaults apply', from(manifest)]);
    rows.push(['Checks', m.checks === 'none' ? 'none declared' : Object.entries(obj(m.checks)).map(([k, c]) => `${k}: ${plain(c)}`).join('; ') || 'not set', from(manifest)]);
    rows.push(['LFS in runs', plain(obj(m.lfs).runs) || 'content (default)', from(manifest)]);
  }
  if (hb) {
    const f = fastLaneSettings(hb);
    rows.push(['Fast lane', f.enabled ? `on; maxFiles ${f.maxFiles}, maxLines ${f.maxLines}, maxSupportFiles ${f.maxSupportFiles}, maxSupportLines ${f.maxSupportLines}; auto selection ${f.auto ? 'on' : 'off'}` : `off (${f.reason})`, from(settings)]);
    const max = obj(hb.parallel).max;
    rows.push(['Parallel places', max === undefined ? `${PARALLEL_DEFAULTS.max} (default)` : plain(max), from(settings)]);
  }
  const s = obj(brief.value?.settings);
  for (const [name, key] of [['Admission', 'admission'], ['Pump confirmation', 'pumpConfirm']]) {
    if (brief.pending) rows.push([name, COMPUTING, from(brief)]);
    if (!brief.value) continue;
    const set = obj(s[key]);
    const value = typeof set.value === 'boolean' ? (set.value ? 'on' : 'off') : plain(set.value);
    rows.push([name, `${value || 'unknown'} (${plain(set.source) || 'unknown'}${set.problem ? `: ${plain(set.problem)}` : ''})`, from(brief)]);
  }
  const body = rows.length ? table(['Setting', 'Value', 'Source'], rows.map(([k, v, src]) => [`<strong>${esc(k)}</strong>`, esc(v), src]), 'tall') : '<p class="empty">No settings source could be read.</p>';
  // DH-1475: Models and Settings sit side by side on a wide screen, so the page stays short.
  return part(project, { id: 'settings', title: 'Settings', sources: [manifest, settings, brief], body });
}

function rolesPart(project, { start, brief }) {
  let body = '';
  if (start.pending) body += `<h3>Role holders</h3><p class="note">${COMPUTING}</p>`;
  if (brief.pending) body += `<h3>Delegations</h3><p class="note">${COMPUTING}</p>`;
  if (start.value) {
    const named = obj(start.value.named);
    const rows = ['owner', 'po', 'coordinator', 'implementer'].map((role) => [`<strong>${role}</strong>`, list(named[role]).map((n) => `<code>${esc(plain(n))}</code>`).join(' ') || '<span class="none">nobody named</span>']);
    body += `<h3>Role holders</h3>${table(['Role', 'Holders (task fields and role defaults)'], rows)}`;
    if (plain(start.value.coordinatorDefault)) body += `<p class="note">Coordinator default for new tasks: <code>${esc(start.value.coordinatorDefault)}</code></p>`;
  }
  if (brief.value) {
    const all = list(brief.value.delegations).slice().reverse();
    body += `<h3>Delegations ${badge(all.length)}</h3>`;
    body += all.length
      ? table(['Role', 'Delegate', 'Delegator', 'Scope', 'Recorded'], all.map((d) => [`<strong>${esc(plain(d?.role))}</strong>`, `<code>${esc(plain(d?.delegate))}</code>`, `<code>${esc(plain(d?.actor))}</code>`, esc(plain(d?.scope)), esc(plain(d?.at))]), 'tall')
      : '<p class="empty">No delegation is recorded on the ledger.</p>';
  }
  return part(project, { id: 'roles', title: 'Roles and delegations', sources: [start, brief], body, wide: true });
}

const CONTENTS = [['release', 'Release'], ['accounts', 'Providers'], ['components', 'Components'], ['models', 'Models'], ['settings', 'Settings'], ['roles', 'Roles']];

// The Setup view's body for one project; `readers` are SETUP_READERS with a test's own over them.
async function setupView(project, readers, signal, now) {
  const read = await loadSetup(project, readers, signal, now);
  const doctor = doctorSource(project, now);
  const start = scriptSource(project, 'start', START, now);
  const brief = scriptSource(project, 'brief', BRIEF, now);
  const waiting = [doctor, start].filter((s) => s.pending);
  const updates = readers.updates ? await readers.updates() : null;
  const all = { ...read, doctor, start, brief, updates, env: readers.env ?? {} };
  return `<h1>Setup</h1>${howLink(project.key, 'setup', 'setup')}
<nav class="setup-contents" aria-label="Setup sections">${CONTENTS.map(([id, label]) => `<a href="#${id}">${label}</a>`).join('')}</nav>
<p class="lead">How the harness is set up for ${esc(project.name)}.</p>
${waiting.length ? `${REFRESH}${waitingFor('Some parts are still being computed', { since: Math.min(...waiting.map((s) => s.since)), now, cls: 'note' })}\n` : ''}<div class="setup">
${releasePart(project, all)}
${accountsPart(project, all)}
${componentsPart(project, all)}
${modelsPart(project, all)}
${settingsPart(project, all)}
${rolesPart(project, all)}
</div>`;
}

const SETUP_STYLE = `
.setup{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,520px),1fr));gap:18px;align-items:start}
.setup-contents{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 14px}
.setup-contents a{padding:4px 12px;border:1px solid var(--line);border-radius:999px;background:var(--panel);font-size:13px;font-weight:600;color:var(--accent);text-decoration:none}
.setup-contents a:hover{background:var(--accent-soft)}
.setup-part{scroll-margin-top:12px;margin:0;padding:18px 20px;min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow)}
.setup-part.wide{grid-column:1/-1}
.part-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 14px;margin:0 0 14px}
.part-head h2{margin:0;font-size:17px}
.part-head>.how-link{margin:0 auto 0 -6px}
.guide{display:flex;flex-wrap:wrap;gap:6px}
.guide-link,.guide-missing{display:inline-block;padding:3px 11px;border-radius:999px;font-size:12px;font-weight:600;text-decoration:none}
.guide-link{background:var(--accent-soft);color:var(--accent)}
.guide-link:hover{text-decoration:underline}
.guide-missing{background:var(--panel-2);color:var(--muted);font-weight:500}
.setup h3{display:flex;align-items:center;gap:6px;margin:18px 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted)}
.setup h3 .badge{margin-left:2px}
.setup .facts{margin:0}
.setup-table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:12px}
.setup-table-wrap.tall{max-height:340px;overflow-y:auto}
table.setup-table{width:100%;border-collapse:collapse;font-size:13px}
table.setup-table th,table.setup-table td{padding:8px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line);overflow-wrap:break-word;word-break:normal}
table.setup-table thead th{position:sticky;top:0;background:var(--panel-2);font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
table.setup-table tbody tr:last-child>*{border-bottom:0}
.setup code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
table.setup-table code{overflow-wrap:normal;white-space:nowrap}
.setup code.route-ref{display:inline-block;min-width:14ch;white-space:normal;overflow-wrap:anywhere}
.setup .auth .type{white-space:nowrap}
.setup .auth .sub{display:block;margin-top:3px;font-size:12px}
.setup .setup-table-wrap.auth{container-type:inline-size}
@container (max-width:620px){.setup .auth thead{display:none}.setup .auth table,.setup .auth tbody,.setup .auth tr,.setup .auth td{display:block}.setup .auth tr{padding:6px 0;border-bottom:1px solid var(--line)}.setup .auth tbody tr:last-child{border-bottom:0}.setup .auth td{padding:3px 12px;border-bottom:0}}
.setup .state{display:inline-block;padding:1px 9px;border-radius:999px;background:var(--panel-2);color:var(--muted);font-size:12px;font-weight:600;white-space:nowrap}
.setup .state.ok{background:var(--state-ok-bg);color:var(--state-ok)}
.setup .state.bad{background:var(--warn-bg);color:var(--warn)}
.setup .none,.setup .from,.setup .note,.setup .source{color:var(--muted)}
.setup .from{font-size:12px}
.setup .about-fold{margin:4px 0 0;font-size:12px}
.setup .about-fold>summary{cursor:pointer;color:var(--muted);font-weight:600}
.setup .about{min-width:260px;max-width:560px;margin:6px 0 0;font-size:12px;font-weight:400;white-space:normal}
.setup .about dt{margin:4px 0 0;font-weight:600;color:var(--muted)}
.setup .about dd{margin:0}
.setup .note{margin:12px 0 0;font-size:13px}
.setup .source{margin:14px 0 0;font-size:12px}
`;

// DH-1231's Setup view: it reads the ledger through the page's verified task script. The route context's `setup` holds
// a caller's own readers, so a test supplies fixtures; `signal` is the page's stop, which ends the reads' children.
export const SETUP_VIEW = {
  id: 'setup', label: 'Setup', manual: 'setup', keepOnSwitch: true, style: SETUP_STYLE,
  icon: '<svg class="icon setup" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6"/><circle cx="10" cy="4.5" r="1.5"/><circle cx="6" cy="11.5" r="1.5"/></svg>',
  help: "<strong>Setup</strong> shows the release, components, accounts, models, settings and roles, read-only; keys show only as present or missing. Under Providers, Workflow authentication lists each profile's routes (an API key or a CLI sign-in), whether each is ready and which profile fresh runs take by default; an API key is named set or not set in the UI process, which does not prove API access. Under the table, Next ready fallback names the first profile after the default whose routes are all ready, not held by a quota reset and not on the default's own account, and why each one before it was skipped; it is advice only, and a run uses it only when started with --profile. It is read when the page starts and kept until it restarts; a recent hb doctor result is reused across a restart. While hb doctor or the roles are still being read, a sliding bar, a clock of how long the read has run and a countdown to the next look show at the top and in each place that waits for hb doctor, and the page reloads itself every 5 seconds. Updates on GitHub, under Release, says whether the hb source checkout's GitHub origin has a newer release or newer source: the page checks it at most once a day, only after 15 minutes with no runs in progress in the named projects, and every page reads the stored answer. The view changes no setting and never shows a key's value.",
  route: ({ project, parts, setup, signal, ctx }) => {
    if (parts[2] !== 'setup' || parts.length !== 3) return null;
    if (project.error) return errorView(project, project.error);
    return setupView(project, { ...SETUP_READERS, ...setup }, signal, ctx?.now ?? Date.now());
  },
};
