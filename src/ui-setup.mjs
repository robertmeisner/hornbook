// DH-1231: the read-only Setup view of hb ui. DH-2883: its first line says whether anything needs repair and lists each
// thing once (src/ui-setup-repairs.mjs). DH-1752: it shows the selected project's harness setup in eight parts:
// how your work runs (one line per job, src/ui-setup-jobs.mjs); accounts and keys; models; run profiles; the active
// release and its builder; the release record's components with the doctor state; settings; and the roles and
// delegations in force. It reads only local sources, once per page start: `hb doctor --json`, the release record and its
// provider-profiles.json, the run journal, the manifest, the ledger's hb.json at the pinned revision and the task
// script's `start --json` and `brief --json`. Every field it shows is picked by name from those sources, so a
// credential value never reaches the page: a key is named present or not set, never shown. A source that cannot be read
// is named with its reason. DH-1834: each part links its manual section; one fold after the parts names each part's
// sources and links the guide sections that explain it, at the commit the page pinned.
// DH-1370: the view does not wait for `hb doctor`: each doctor place says it is being computed and the page refreshes
// itself until the doctor read settles. DH-1415: the page starts every read when it starts, and the view answers once the
// release record, the manifest and hb.json are read; `start`, `brief` and doctor places say they are being computed until
// they settle. A successful doctor result is kept in the project's state folder and reused after a restart while the
// release, the lock file and the pinned component versions are unchanged and the result is at most 15 minutes old.
// DH-1600: the Release part's Updates on GitHub row is read from the update checker's cache file on every render
// (src/ui-update-check.mjs); a render never starts the check.
// DH-2566: the Release part names the bases of the shown release (bases.json) and each component's fold its skills.
// DH-2866: a release that records its layers shows them in a table that opens the Components part, instead of the bases,
// and each component's fold gives its skills and workflows with their first sentence.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fastLaneSettings } from '../components/backlog/lib/fast-lane.mjs';
import { BUILD_MODEL } from '../components/backlog/lib/format.mjs';
import { PARALLEL_DEFAULTS } from '../components/backlog/lib/groom.mjs';
import { taskSizeFacts } from '../components/backlog/lib/task-size-line.mjs';
import { repairPrompt } from './agent-prompt.mjs';
import { DEEPSEEK, keyNeeds, onDeepseek } from './models.mjs';
import { lockPath, manifestPath, statePath } from './names.mjs';
import { releasePath } from './project.mjs';
import { readRunJournal, runJournalRows } from './runs.mjs';
import { ONLY_THERE } from './ui-assets/fun/now.mjs';
import { errorView } from './ui-backlog.mjs';
import { badge, chip, dateText, escapeHtml as esc, howLink } from './ui-components.mjs';
import { addressOf, firstSentence, headingIds, slug } from './ui-documents.mjs';
import { spawnScript, verifyScript } from './ui-reads.mjs';
import { RENEW_SPACE, worktreeSpace } from './ui-work-facts.mjs';
import { accountProblem } from './profile-status.mjs';
import { howWorkRuns, needOf, pickOf, readiness, routeNeed } from './ui-setup-jobs.mjs';
import { faultsOf, repairsOf, verdictOf } from './ui-setup-repairs.mjs';
import { skillDescription } from './skill-condition.mjs';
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

// DH-2190: the origin remote's fetch address, or null when there is none or Git cannot be read.
export function readOrigin(project) {
  const res = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: project.dir, encoding: 'utf8', windowsHide: true });
  return res.status === 0 ? res.stdout.trim() || null : null;
}

// The line under the heading: the folder, and the origin address without the user info of a scheme address (a password
// or token written into it); an http or https address is a link.
function whereLine(project, origin) {
  const url = typeof origin === 'string' ? origin.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, '$1') : '';
  const repo = !url ? '' : /^https?:\/\//i.test(url) ? `<a href="${esc(url)}">${esc(url)}</a>` : `<code>${esc(url)}</code>`;
  return `<p class="setup-where">Folder <code>${esc(project.dir)}</code>${repo && ` · Repository ${repo}`}</p>`;
}

// DH-2566: the git bases the shown release was built on: the build writes bases.json only when it pins one, so an
// installed release without the file has none.
function readBases(project) {
  const dir = releasePath(project.dir, project.release);
  if (!fs.existsSync(dir)) throw new Error(`release ${project.release} is not installed here`);
  const bases = readJson(path.join(dir, 'bases.json'), {});
  if (!bases || typeof bases !== 'object' || Array.isArray(bases)) throw new Error('bases.json is not an object');
  return Object.entries(bases).map(([id, pin]) => ({ id, version: plain(obj(pin).version) }));
}

// Only a folder with a SKILL.md is a skill.
const holdsSkill = (folder) => fs.existsSync(path.join(folder, 'SKILL.md'));

// DH-2866: the first sentence of a skill's description, for a release that records its layers; '' without one.
const layersOf = (release) => list(obj(release).layers).map(obj);
const skillSentence = (release, folder) => (layersOf(release).length && holdsSkill(folder)
  ? firstSentence(skillDescription(fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8')), Infinity) : '');

// DH-2566: the skills in the release's Claude plugin folders, as [skill, component id, first sentence]: the release
// record's own skills field names only the Codex copies and the standalone skills.
function readPluginSkills(project, release) {
  return list(obj(release).plugins).flatMap(({ id, dir }) => {
    const root = path.join(releasePath(project.dir, project.release), 'claude', dir, 'skills');
    return fs.existsSync(root) ? fs.readdirSync(root).filter((name) => holdsSkill(path.join(root, name))).map((name) => [name, id, skillSentence(release, path.join(root, name))]) : [];
  });
}

// The default readers, with the page's verified task script as `task`; a test passes its own over them.
const SETUP_READERS = {
  doctor: readDoctor,
  release: (project) => readJson(path.join(releasePath(project.dir, project.release), 'release.json')),
  bases: readBases,
  pluginSkills: readPluginSkills,
  manifest: (project) => readJson(manifestPath(project.dir)),
  settings: readLedgerSettings,
  origin: readOrigin,
  // DH-1752: the release's provider profiles (null when it has none) and the run journal's text (null when there is none).
  profiles: (project) => readJson(path.join(releasePath(project.dir, project.release), 'provider-profiles.json'), null),
  journal: (project) => readRunJournal(project.dir),
  env: process.env,
  task: (project, args, opts) => { verifyScript(project); return spawnScript(project, args, opts); },
};

async function attempt(label, read) {
  try { return { label, value: await read() }; } catch (e) { return { label, problem: oneLine(e) }; }
}

const DOCTOR_NAME = 'hb doctor';
const DOCTOR = `${DOCTOR_NAME} --json`;
const START = 'the task script start --json';
const BRIEF = 'the task script brief --json';

// Only the doctor fields the parts read, each a plain value, so neither the page nor the stored file holds anything
// else doctor reports (its environment, for example). DH-2883: of the warnings it holds the number and the names of the
// faults src/ui-setup-repairs.mjs knows, never a text; of the changed files the number. A stored result goes through here
// again, so each field also reads its own reduced form.
const prim = (v) => (['string', 'number', 'boolean'].includes(typeof v) ? v : undefined);
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, prim(obj(o)[k])]));
const ROUTE_FIELDS = ['provider', 'mode', 'reference', 'vendor', 'state', 'detail', 'reset'];
// DH-1562: a stored result of the earlier shape kept routes without their state, and DH-2883 no next steps, so it is read again.
const currentShape = (result) => Array.isArray(obj(result).nextSteps) && typeof result.warnings === 'number' && list(obj(obj(result).profiles).profiles).every((p) => list(obj(p).routes).every((r) => typeof obj(r).state === 'string'));
function doctorFields(report) {
  const d = obj(report), q = obj(d.quota), p = obj(d.profiles);
  return {
    ...pick(d, ['previous']), versions: pick(d.versions, ['hb', 'order', 'note', 'merge']),
    ...(Array.isArray(d.nextSteps) && { nextSteps: d.nextSteps.map((s) => pick(s, ['id', 'what', 'actor', 'step', 'check'])).filter((s) => plain(s.id) && plain(s.what) && plain(s.step)) }),
    rtk: pick(d.rtk, ['codexHook', 'hookVersion', 'pin']),
    drift: typeof d.drift === 'number' ? d.drift : list(d.drift).length,
    warnings: typeof d.warnings === 'number' ? d.warnings : list(d.warnings).length,
    faults: Array.isArray(d.warnings) ? faultsOf(d.warnings) : list(d.faults).filter((id) => typeof id === 'string'),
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
const doctorLabel = (at) => `${DOCTOR}, read at ${Number.isFinite(Date.parse(at)) ? `${dateText(at)} UTC` : at}`;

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
    const [release, bases, manifest, settings, profiles, journal, origin] = await Promise.all([
      attempt(`the release record of ${project.release}`, () => readers.release(project)),
      attempt("the release's bases.json", () => readers.bases(project)),
      attempt(path.basename(manifestPath(project.dir)), () => readers.manifest(project)),
      attempt(`the ledger's hb.json at ${String(project.ledger).slice(0, 12)}`, () => readers.settings(project)),
      attempt("the release's provider-profiles.json", () => readers.profiles(project)),
      // DH-1752: only the newest journal row that names a profile is kept; nothing else of the journal reaches the page.
      attempt('the run journal runs.jsonl', async () => {
        let newest = null;
        for (const { row } of runJournalRows(await readers.journal(project))) if (typeof obj(obj(row).profile).id === 'string' && row.profile.id) newest = { profile: { id: row.profile.id } };
        return newest ? [newest] : [];
      }),
      attempt('git remote get-url origin', () => readers.origin(project)),
    ]);
    const pluginSkills = await attempt("the release's plugin skill folders", () => readers.pluginSkills(project, release.value));
    return { release, bases, pluginSkills, manifest, settings, profiles, journal, origin };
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
  work: [['docs/guide/models.md', 'Choosing the model for each step']],
  models: [['docs/guide/models.md', 'Choosing the model for each step']],
  profiles: [['docs/guide/runs.md', 'Continuing a quota-stopped run on another account']],
  settings: [['docs/guide/models.md', 'Spend limits'], ['docs/guide/models.md', 'Jev mode']],
  space: [['docs/guide/clean-success.md', 'Save a snapshot for the Setup page']],
  roles: [['docs/guide/roles.md', 'Roles and the skill of each role']],
};

// A link to the Documents view's address for a guide heading that exists at the pinned commit; otherwise the command that
// prints the section, which every project has.
function guideLinks(project, links) {
  const docs = project.docs;
  project.guideIds ??= new Map();
  return links.map(([file, heading]) => {
    if (!project.guideIds.has(file)) {
      let ids = null;
      try { if (docs && !docs.error) ids = headingIds(docs, file); } catch { /* unreadable: the command serves */ }
      project.guideIds.set(file, ids);
    }
    const id = slug(heading);
    if (!project.guideIds.get(file)?.has(id)) return `<span class="guide-missing">${esc(heading)}: <code>hb guide ${path.basename(file, '.md')}#${id}</code></span>`;
    return `<a class="guide-link" href="${esc(addressOf(project.key, file))}#${esc(encodeURIComponent(id))}">${esc(heading)}</a>`;
  }).join('');
}

// ---- Rendering helpers -------------------------------------------------------------------------------------------

const problems = (sources) => {
  const bad = sources.filter((s) => s.problem);
  return bad.length ? `<ul class="source-problems">${bad.map((s) => `<li class="source-problem">${esc(s.label)} cannot be read: ${esc(s.problem)}</li>`).join('')}</ul>` : '';
};
const facts = (rows) => `<dl class="facts">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
// DH-1752: every cell names its column, so a narrow window shows each row as a card (the @container rule below).
// DH-2883: it shows the first rows there, every row with a sign, and how many more; a table in a fold of its own is `whole`.
const FIRST_ROWS = 5;
const SIGNED = /class="(?:state bad|to-repair)"/;
const table = (head, rows, { cls = '', whole = false } = {}) => `<div class="setup-table-wrap${cls ? ` ${cls}` : ''}"><table class="setup-table"><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td data-label="${esc(head[i] ?? '')}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table>${whole ? '' : moreRows(rows.slice(FIRST_ROWS).filter((r) => !r.some((c) => SIGNED.test(c))).length)}</div>`;
const moreRows = (n) => (n ? `<details class="more-rows"><summary>${n} more row${n === 1 ? '' : 's'}</summary></details>` : '');
const SET = 'key found';
const NOT_SET = 'key not found';
// DH-2883: a key in Accounts and keys: amber only when the project's work needs it now.
const KEY_STATE = { present: 'present', needed: 'not set', unused: 'not set, not used', unknown: 'not set, need not known yet' };
const TONE = { 'signed in': 'ok', present: 'ok', ready: 'ok', [SET]: 'ok', 'Pi runtime ready': 'ok', 'signed out': 'bad', 'Pi runtime unavailable': 'bad', [KEY_STATE.needed]: 'bad', unavailable: 'bad', [NOT_SET]: 'bad', problem: 'bad', 'older than the builder': 'bad' };
// A `quiet` state is a fault nothing in use feels, so it takes no amber.
const state = (text, title, quiet = false) => chip(text, `state${TONE[text] && !(quiet && TONE[text] === 'bad') ? ` ${TONE[text]}` : ''}`, title);
const dash = '<span class="none">&mdash;</span>';
const COMPUTING = 'being computed';
const computing = `<span class="none">${COMPUTING}</span>`;
const REFRESH = '<meta http-equiv="refresh" content="5">';
// DH-1686: a place waiting for the health check: the sliding bar, a clock from the doctor read's start and the countdown.
const doctorWait = (doctor) => waitingFor(`hb doctor is ${COMPUTING}`, { since: doctor.since, now: doctor.now, cls: 'note' });
const shown = (v) => (plain(v) && plain(v) !== 'n/a' ? esc(plain(v)) : dash);
// DH-1752: a time as a person reads it, "14 Dec 2026, 19:14 UTC"; text that is no time stays as written.
const when = (at) => (Number.isFinite(Date.parse(at)) ? `${dateText(at)} UTC` : plain(at));

// DH-1752: `def` is the part's one-line definition, shown first under its title. DH-1834: the part's sources and guide
// sections go to the Sources and guides fold, so a part returns them beside its markup.
function part(project, { id, title, def = '', sources, body }) {
  const html = `<section class="setup-part" id="${id}" aria-labelledby="${id}-title"><div class="part-head"><h2 id="${id}-title">${esc(title)}</h2>${howLink(project.key, 'setup', title.toLowerCase().replaceAll(' ', '-'))}</div>
${def ? `<p class="part-def">${esc(def)}</p>` : ''}${problems(sources)}${body}</section>`;
  return { id, title, sources, html };
}

// DH-1834: one closed fold after the parts: per part, the sources it was read from and its guide sections.
const sourcesFold = (project, parts) => `<details class="setup-sources"><summary>Sources and guides</summary>${table(['Part', 'Read from', 'Guide'],
  parts.map((p) => [`<strong>${esc(p.title)}</strong>`, p.sources.map((s) => `${esc(s.label)}${s.pending ? ' (being computed)' : ''}`).join(', '), guideLinks(project, GUIDE[p.id])]), { whole: true })}</details>`;

// DH-2883: the first line under the heading: whether anything needs repair, how many warnings doctor gave, and each repair
// with who takes it. A step that is one command is shown as one. DH-2954: one for an agent has a button that copies the
// text to hand over; src/ui-assets/fun/copy.mjs answers the press.
const COMMAND = /^(?:[A-Z_]+=\S+ )*(?:hb|claude|codex|npm|npx|git) [^,;()]+$/;
const stepText = (step) => (COMMAND.test(step) ? `run <code>${esc(step)}</code>` : `${esc(step)}${step.endsWith('.') ? '' : '.'}`);
const handOver = (project, item) => ` <span class="hand-over"><span class="hand-text" hidden>${esc(repairPrompt(project.name, item))}</span><button type="button" data-copy="Copy for an agent" aria-label="Copy the text for an agent: ${esc(item.what)}">Copy for an agent</button></span>`;
function firstLine(project, items, unknown, doctor) {
  const n = doctor.value?.warnings;
  const gave = doctor.value ? ` <span class="gave"><code>hb doctor</code> gave ${n ? `${n} warning${n === 1 ? '' : 's'}; the command prints ${n === 1 ? 'it' : 'them'}.` : 'no warning.'}</span>` : '';
  const rows = items.map((i) => `<li>${esc(i.what)}. <span class="who">${i.actor === 'person' ? 'A person' : 'An agent'}:</span> ${stepText(i.step)}${i.actor === 'person' ? '' : handOver(project, i)}</li>`);
  return `<div class="setup-first"><p class="setup-verdict"><strong>${esc(verdictOf(items, unknown))}</strong>${gave}</p>${rows.length ? `<ul class="setup-problems">${rows.join('')}</ul>` : ''}</div>${items.some((i) => i.actor !== 'person') ? '<script type="module" src="/hb-ui/fun/copy.mjs"></script>' : ''}`;
}

// ---- The parts ---------------------------------------------------------------------------------------------------

const ENV_SRC = { label: 'the page environment (names only)' };
const SIGN_TEXT = { ready: 'ready', problem: 'problem', unknown: 'unknown', computing: COMPUTING };

// DH-1752: How your work runs: which profile runs use and one line per job. DH-2883: its problems stand in the first line's list.
function workPart(project, { release, profiles, journal, doctor, work }) {
  const { inUse } = work;
  const using = !inUse ? "Runs use the release's own mapping; no profile is in use."
    : inUse.from === 'journal' ? `Runs use the profile ${inUse.id}, named by the newest run in the run journal.`
      : `Runs use the default profile ${inUse.id}; no run in the run journal names a profile yet.`;
  const rows = work.jobs.map((j) => [`<strong>${esc(j.job)}</strong>`, shown(j.provider), `<code>${shown(j.model)}</code>`, shown(j.effort),
    `${esc(j.signIn.label)}${j.signIn.reference ? ` <code>${esc(j.signIn.reference)}</code>` : ''}`, j.sign === 'computing' ? computing : state(SIGN_TEXT[j.sign])]);
  const body = release.value ? `<p class="note">${esc(using)}</p>${table(['Job', 'Provider', 'Model', 'Effort', 'Signs in with', 'State'], rows)}` : '';
  return part(project, { id: 'work', title: 'How your work runs', def: 'Who does each job in a run: its provider, model and effort, and the account or key hb signs in with.',
    sources: [release, profiles, journal, doctor, ENV_SRC], body });
}

// DH-1600: the "Updates on GitHub" row from the update checker's status, read from its cache file on each render.
const checkedAt = (at) => (Number.isFinite(Date.parse(at)) ? ` <span class="from">checked ${esc(when(at))}</span>` : '');
const external = (href, text) => `<a href="${esc(href)}" rel="noreferrer">${esc(text)}</a>`;
function updatesRow(status) {
  if (status.reason) return `<span class="none">not checked: ${esc(status.reason)}</span>`;
  const { url, entry } = status;
  const r = entry?.result;
  if (!r) return '<span class="none">not checked yet; checks after 15 minutes with no runs in progress</span>';
  // DH-1752: a lookup that needs sign-in says how to check by hand.
  if (r.reason && url && String(r.reason).startsWith('needs sign-in')) return `${state('unavailable')} The hb source repository could not be read without sign-in; to check by hand, run <code>git ls-remote ${esc(url)} HEAD</code> where you are signed in to GitHub.${checkedAt(entry.checkedAt)}`;
  if (r.reason) return `${state('unavailable')} ${esc(r.reason)}${checkedAt(entry.checkedAt)}`;
  const parts = [r.release && `release ${external(`${url}/releases/tag/${r.release.tag}`, r.release.version)}`, r.newerSource && `source ${external(`${url}/commit/${r.head}`, String(r.head).slice(0, 12))}`].filter(Boolean);
  return `${parts.length ? `${state('newer')} ${parts.join(' and ')}` : state('current')}${checkedAt(entry.checkedAt)}`;
}

// DH-2181: the code hbId puts in brackets is a fingerprint of hb's files, not a commit, so it is named; an hb newer or
// older than the release's builder is marked, with doctor's note on what that means as the mark's title.
const ORDER_MARK = { newer: 'newer than the builder', older: 'older than the builder' };
function readingRow(v) {
  const [, version, code] = /^(.*) \(([^()]+)\)$/.exec(plain(v.hb)) ?? [];
  const value = code ? `${esc(version)} <span class="none">fingerprint ${esc(code)}</span>` : shown(v.hb);
  return ORDER_MARK[v.order] ? `${value} ${state(ORDER_MARK[v.order], plain(v.note))}` : value;
}

// DH-2566: the harnesses the release was built on, each with its pinned version.
function basesRow({ value, problem }) {
  if (problem) return `<span class="none">cannot be read: ${esc(problem)}</span>`;
  return value.map((b) => `<code>${esc(b.id)}</code> ${b.version ? `version ${esc(b.version)}` : 'version not recorded'}`).join('<br>') || '<span class="none">no harness from a Git address is recorded; a harness taken from a folder is not recorded in a release</span>';
}

function releasePart(project, { release, bases, doctor, updates, change }) {
  const r = obj(release.value);
  const v = obj(doctor.value?.versions);
  const rows = [[change ? 'Snapshot release' : 'Active release', esc(project.release)]];
  if (release.value) {
    rows.push(['Release version', shown(r.version)], [change ? 'Snapshot builder' : 'Built by hb', shown(obj(r.builder).version)]);
    if (plain(obj(r.builder).revision)) rows.push(['Builder revision', esc(plain(r.builder.revision))]);
  }
  // DH-2866: the layers table of the Components part says what the release is built on.
  const layered = layersOf(r).length > 0;
  if (!layered) rows.push(['Built on', basesRow(bases)]);
  if (doctor.value) rows.push(['Previous release', shown(doctor.value.previous ?? 'none')], ['hb reading it now', readingRow(v)]);
  else if (doctor.pending) rows.push(['Previous release', computing], ['hb reading it now', computing]);
  if (updates) rows.push(['Updates on GitHub', updatesRow(updates)]);
  return part(project, { id: 'release', title: change ? 'Release and builder at startup' : 'Release and builder',
    // The row gives the bases problem, so the part does not list it again.
    sources: [release, ...(layered ? [] : [{ label: bases.label }]), doctor], body: facts(rows) });
}

// DH-1391: the component's own texts from the release record, each under its label; an older record carries none.
const ABOUT = [['description', 'What it is'], ['rationale', 'Why the harness uses it'], ['effect', 'What it changes']];
const NO_ABOUT = '<span class="none">no description in this release</span>';
const skillNames = (names) => names.map((name) => `<code>${esc(name)}</code>`).join(', ');
// DH-2866: with a first sentence each name has a line of its own.
const brought = (label, names, sentences) => (!names.length ? ''
  : `<dt>${label} it brings</dt>${sentences ? names.map((name) => `<dd><code>${esc(name)}</code> ${esc(sentences.get(name) ?? '')}</dd>`).join('') : `<dd>${skillNames(names)}</dd>`}`);
// DH-1475: folded behind "About", so each component stays one short row. DH-2566: the skills it brings close the fold,
// and DH-2866 its workflows.
function about(c, brings) {
  const texts = ABOUT.some(([k]) => plain(c[k])) ? ABOUT.map(([k, label]) => `<dt>${label}</dt><dd>${plain(c[k]) ? esc(plain(c[k])) : NO_ABOUT}</dd>`).join('') : '';
  return `<details class="about-fold"><summary>About</summary>${texts ? '' : `<div class="about">${NO_ABOUT}</div>`}${texts || brings ? `<dl class="about">${texts}${brings}</dl>` : ''}</details>`;
}

// DH-2866: the harness layers, the project first, and what each does to the components. The shipped layer counts its own.
const ORIGIN = { project: 'this project', folder: 'a folder', shipped: 'shipped with hb' };
const DOES = [['brings', 'Brings'], ['replaces', 'Replaces', ' with its own'], ['changes', 'Changes'], ['switchesOn', 'Switches on'], ['switchesOff', 'Switches off'], ['leavesOut', 'Leaves out']];
const layersTable = (layers) => table(['Layer', 'Version', 'Comes from', 'What it does'], layers.map((l) => {
  const does = DOES.map(([k, verb, after = '']) => {
    const ids = list(l[k]);
    if (!ids.length) return '';
    return k === 'brings' && l.origin === 'shipped' ? `Brings ${ids.length} component${ids.length === 1 ? '' : 's'}` : `${verb} ${skillNames(ids)}${after}`;
  }).filter(Boolean);
  return [plain(l.name) ? `<strong>${esc(plain(l.name))}</strong>` : '<span class="none">no name</span>', shown(l.version),
    ORIGIN[l.origin] ?? `<code class="route-ref">${esc(plain(l.origin))}</code>`, does.join('<br>') || '<span class="none">Changes no component</span>'];
}));

function componentsPart(project, { release, pluginSkills, doctor, repairs }) {
  const r = obj(release.value);
  const known = obj(r.components);
  // DH-2640: the record names every folder and file beside a component's skills, so a name the release holds without a
  // SKILL.md is left out; a name the release holds nothing for stays as recorded.
  const recorded = Object.entries(obj(r.skills)).filter(([name]) => {
    const folder = path.join(releasePath(project.dir, project.release), 'skills', name);
    return holdsSkill(folder) || !fs.existsSync(folder);
  });
  const owned = [...recorded.map(([name, s]) => [name, obj(s).component, skillSentence(r, path.join(releasePath(project.dir, project.release), 'skills', name))]), ...list(pluginSkills.value)];
  const skillsOf = (match) => [...new Set(owned.filter(([, id]) => match(id)).map(([name]) => name))].sort();
  const layers = layersOf(r);
  const flows = Object.entries(obj(r.workflows)).map(([name, w]) => [name, obj(w)]).sort(([a], [b]) => (a < b ? -1 : 1));
  const skillSays = layers.length ? new Map(owned.map(([name, , says]) => [name, says])) : null;
  const flowSays = new Map(flows.map(([name, w]) => [name, firstSentence(plain(w.description), Infinity)]));
  const brings = (id) => brought('Skills', skillsOf((owner) => owner === id), skillSays)
    + brought('Workflows', flows.filter(([, w]) => w.component === id).map(([name]) => name), flowSays);
  const unowned = skillsOf((id) => !Object.hasOwn(known, id));
  const rows = new Map(list(doctor.value?.components).filter((c) => plain(c?.id)).map((c) => [c.id, c]));
  const unread = doctor.value ? dash : doctor.pending ? computing : '<span class="none">not read</span>';
  const body = release.value
    ? (layers.length ? `${layersTable(layers)}<h3>Every component</h3>` : '') + table(['Component', 'Kind', 'Pinned', 'Installed', 'Active and hooks', 'Signed in'], Object.entries(known).map(([id, c]) => {
      const d = rows.get(id);
      const pinned = obj(obj(r.tools)[id]).version ?? obj(c).version;
      const signs = repairs.filter((i) => i.component === id).map((i) => `<span class="to-repair">${esc(i.what)}</span>`).join('');
      return [`<strong>${esc(id)}</strong>${obj(c).enabled === false ? ' <span class="state">disabled</span>' : ''}${signs}${about(obj(c), brings(id))}`, shown(obj(c).kind), `<code>${shown(pinned)}</code>`,
        d ? shown(d.installed) : unread, d ? shown(d.active) : unread, d ? shown(d.authenticated) : unread];
    })) + (unowned.length ? `<p class="note">Skills the release names no component for: ${skillNames(unowned)}</p>` : '')
    : '';
  return part(project, { id: 'components', title: 'Components', sources: [release, pluginSkills, doctor], body });
}

// The sign-in state doctor reports for one account on its archon row ("codex true, claude false (...)").
function signedIn(doctor, account) {
  if (doctor.pending) return COMPUTING;
  if (!doctor.value) return 'unknown';
  const text = plain(list(doctor.value.components).find((c) => c?.id === 'archon')?.authenticated);
  const m = new RegExp(`\\b${account} (true|false)\\b`).exec(text);
  return m ? (m[1] === 'true' ? 'signed in' : 'signed out') : 'unknown';
}

// DH-1752: how much of an account's usage limit is left, and when it resets.
function usageOf(doctor, account) {
  if (doctor.pending) return COMPUTING;
  const row = list(doctor.value?.quota?.rows).find((q) => q?.account === account);
  if (!row || row.unknown) return doctor.value?.quota?.unavailable ? 'quota unreadable' : 'no recent limit reading';
  const used = Number(row.usedPercent);
  const left = row.atLimit ? 'none left' : row.usedPercent !== null && Number.isFinite(used) ? `${Math.max(0, 100 - used)}% left` : 'limit not reached';
  return `${left}; resets ${when(row.reset)}`;
}

// DH-1752: Accounts and keys: the accounts hb signs in with, then the keys, in two tables. DH-2883: only a key or an
// account the project's work needs now (`work.needs`) is amber; `known` is false while that is not known.
function accountsPart(project, { release, manifest, doctor, env, work, known }) {
  const r = obj(release.value);
  const agents = list(r.agents).filter((a) => typeof a === 'string');
  const accounts = [];
  const accountState = (text, id) => (text === 'signed out' && known && !work.needs.has(id) ? state('signed out, not used') : state(text, '', !work.needs.has(id)));
  for (const account of ['claude', 'codex'].filter((a) => agents.includes(a) || !release.value)) {
    accounts.push([`<strong>${account}</strong>`, 'the usual sign-in', accountState(signedIn(doctor, account), needOf({ kind: 'account', provider: account, reference: '' })), esc(usageOf(doctor, account))]);
  }
  // A profile's own CLI sign-in, once per account folder, with the profiles that use it.
  const folders = new Map();
  for (const p of list(doctor.value?.profiles?.profiles)) {
    for (const route of list(p?.routes).map(obj)) {
      if (route.mode === 'api-key' || route.mode === 'keyless' || !plain(route.reference)) continue;
      const k = `${plain(route.provider)}\0${plain(route.reference)}`;
      if (!folders.has(k)) folders.set(k, { route, ids: [] });
      folders.get(k).ids.push(plain(p.id));
    }
  }
  for (const { route, ids } of folders.values()) {
    accounts.push([`<strong>${esc(plain(route.provider))}</strong>`, `<code>${esc(plain(route.reference))}</code> <span class="none sub">profile ${esc(ids.join(', '))}</span>`,
      accountState(READY_TEXT.cli[readiness(route, env)], routeNeed(route)), plain(route.reset) ? esc(`resets ${when(route.reset)}`) : dash]);
  }
  const keys = new Map();
  const need = (name, why) => { if (ENV_NAME.test(name) && !keys.has(name)) keys.set(name, why); };
  // The same needs hb run checks before a launch: each pick's `key` and a set's route key.
  for (const [name, by] of keyNeeds(obj(obj(r.archon).models), obj(r.archon).modelSource)) need(plain(name), plain(by).startsWith('set:') ? `the model set ${plain(by).slice(4)}` : `the step ${plain(by)}`);
  const steps = Object.values(obj(obj(r.archon).models)).flatMap((w) => Object.values(obj(w)));
  if (steps.some((s) => typeof s?.model === 'string' && onDeepseek(s))) need(DEEPSEEK.key, 'the DeepSeek steps');
  for (const n of work.needs.values()) if (n.signIn.kind === 'key') need(n.signIn.reference, n.jobs.length ? n.jobs.join(', ') : n.steps.length ? `the step ${n.steps[0]}` : `profile ${n.profile}`);
  for (const p of list(doctor.value?.profiles?.profiles)) for (const route of list(p?.routes)) if (route?.mode === 'api-key') need(plain(route.reference), `profile ${plain(p.id)}`);
  for (const [vendor, name] of Object.entries(obj(obj(obj(manifest.value?.providers).pi).keys))) need(plain(name), `pi (${vendor})`);
  const keyState = (name) => (typeof env[name] === 'string' && env[name] !== '' ? 'present' : work.needs.has(needOf({ kind: 'key', reference: name })) ? 'needed' : known ? 'unused' : 'unknown');
  const keyRows = [...keys].map(([name, why]) => [`<code>${esc(name)}</code>`, esc(why), state(KEY_STATE[keyState(name)])]);
  if (doctor.pending) keyRows.push(['<span class="none">profile keys</span>', 'the provider profiles', computing]);
  const body = `<h3>Accounts</h3>${accounts.length ? table(['Account', 'Where', 'Signed in', 'Usage left'], accounts) : '<p class="empty">The release names no account.</p>'}`
    + `<h3>Keys</h3>${keyRows.length ? table(['Key', 'Needed by', 'State'], keyRows) : '<p class="empty">No key is needed.</p>'}`;
  return part(project, { id: 'accounts', title: 'Accounts and keys', def: 'How hb signs in to each provider: an account on this machine or a key in its environment.',
    sources: [release, manifest, doctor, ENV_SRC], body });
}

const READY_TEXT = {
  'api-key': { ready: SET, unavailable: NOT_SET },
  keyless: { ready: 'Pi runtime ready', unavailable: 'Pi runtime unavailable', unverified: 'Pi runtime unknown' },
  cli: { ready: 'signed in', unavailable: 'signed out', unverified: 'unknown' },
};

// DH-1562: one route of a profile as its type, its reference and its readiness; `quiet` when no work needs it now.
function routeCells(r, env, quiet) {
  const notes = [];
  const kind = r.mode === 'api-key' || r.mode === 'keyless' ? r.mode : 'cli';
  const ready = accountProblem(r) ? 'unavailable' : READY_TEXT[kind][readiness(r, env)];
  const type = { 'api-key': 'API key', keyless: 'Keyless', cli: 'CLI sign-in' }[kind];
  if (kind === 'api-key' && r.provider === 'pi') notes.push('Pi runtime not probed');
  // DH-1930: the hover on a key's label says where hb ui looked and what it means for runs.
  const ref = plain(r.reference);
  const title = kind !== 'api-key' ? '' : ready === SET ? `${ref} is set in the environment hb ui was started in. Its presence does not prove API access.`
    : `${ref} is not set in the environment hb ui was started in. A run on this profile started where ${ref} is missing is refused before Archon starts.`;
  if (kind === 'cli' && plain(r.detail) && r.detail !== ready) notes.push(plain(r.detail));
  if (plain(r.reset)) notes.push(`resets ${when(r.reset)}`);
  const by = [r.provider, r.vendor].map(plain).filter(Boolean).join(' ');
  return [`<span class="type">${type}</span>${by ? ` <span class="none sub">${esc(by)}</span>` : ''}`, `<code class="route-ref">${esc(plain(r.reference))}</code>`,
    `${state(ready, title, quiet)}${notes.length ? ` <span class="none sub">${esc(notes.join('; '))}</span>` : ''}`];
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

// DH-1565: the fallback line under the profile routes, for a roster fresh runs can select. DH-1752: a "held until" reason
// shows its time as a person reads it; nextFallback's own value is unchanged.
function fallbackLine(next) {
  if (!next) return '';
  const id = next.profile && esc(next.profile);
  const reason = (s) => esc(String(s.reason).replace(/^held until (.+)$/, (m, at) => `held until ${when(at)}`));
  const skipped = next.skipped.length ? `<p class="note">Skipped: ${next.skipped.map((s) => `${esc(s.id)} (${reason(s)})`).join(', ')}.</p>` : '';
  return `<p class="note">Next ready fallback: ${id ? `${id}. Nothing switches to it by itself; a run uses it only when started with --profile ${id}.` : 'none.'}</p>${skipped}`;
}

// DH-1752: Run profiles: the allowed profiles, each profile route of the active release with the profile recent runs use
// and the default marked, the next ready fallback, and the manifest's profiles the release does not hold. It never names
// a value, a token or an account identity.
function runProfiles(manifest, doctor, env, { inUse, needs }) {
  if (doctor.pending) return doctorWait(doctor);
  if (!doctor.value) return '';
  const p = doctor.value.profiles;
  const conventional = "runs use the release's own mapping and the accounts and keys under Accounts and keys.";
  if (p?.status === 'unavailable') return `<p class="source-problem">Provider profiles unavailable: ${esc(plain(p.reason))}</p>`;
  const policy = obj(obj(manifest.value).providerProfiles);
  const allowed = new Set(list(p?.allowed).map(plain));
  const outside = [...new Set([...Object.keys(obj(policy.profiles)), ...list(policy.allowed).map(plain)])].filter((id) => id && !allowed.has(id));
  const extra = outside.length ? `<p class="note">In the manifest, not in the active release: ${outside.map((id) => `<code>${esc(id)}</code>`).join(', ')}.</p>` : '';
  if (!p) return `<p class="note">No provider profile roster: ${conventional}</p>${extra}`;
  const recent = inUse?.from === 'journal' ? inUse.id : null;
  const rows = list(p.profiles).flatMap((x) => {
    const marks = [plain(x?.id) === recent && chip('Used by recent runs', 'state ok'), p.selectable && x?.default === true && chip('Default', 'state')].filter(Boolean);
    const id = `<strong class="profile">${esc(plain(x?.id))}</strong>${marks.length ? ` ${marks.join(' ')}` : ''}`;
    const routes = list(x?.routes).map((r) => [id, ...routeCells(obj(r), env, !needs.has(routeNeed(obj(r))))]);
    return routes.length ? routes : [[id, dash, dash, '<span class="none">no account route</span>']];
  });
  const allowedLine = p.status === 'ok' ? `<p>Allowed: ${list(p.allowed).map((id) => `<span class="state">${esc(plain(id))}${id === p.default ? ' (default)' : ''}</span>`).join(' ') || 'none'}${p.selectable ? '; a run may select one' : ''}.</p>` : '';
  return allowedLine + (p.selectable ? '' : `<p class="note">This release's profiles are a roster only: ${conventional}</p>`)
    + (rows.length ? table(['Profile', 'Type', 'Reference', 'Readiness'], rows, { cls: 'auth' }) : '<p class="empty">The release lists no profile.</p>')
    + fallbackLine(nextFallback(p, { env, now: Date.now() })) + extra;
}

function profilesPart(project, { manifest, doctor, journal, env, work }) {
  return part(project, { id: 'profiles', title: 'Run profiles', def: 'Named setups a run can choose, each with its own accounts, keys and models.',
    sources: [manifest, doctor, journal, ENV_SRC], body: runProfiles(manifest, doctor, env, work) });
}

// DH-1752: Models: the source, the default for steps not listed, and every step folded, read from the mapping runs use.
// DH-2883: the five jobs stand once, in How your work runs.
function modelsPart(project, { release, profiles, journal, doctor, work }) {
  const archon = obj(obj(release.value).archon);
  let body = '';
  if (release.value) {
    body += facts([['Model source', shown(archon.modelSource ?? 'default profile')], ['Default, for steps not listed', `${shown(archon.provider)} ${shown(archon.model)} ${shown(archon.effort)}`]]);
    const own = obj(work.profile?.models);
    const names = new Map();
    for (const models of [obj(archon.models), own]) for (const [wf, s] of Object.entries(models)) for (const step of Object.keys(obj(s))) names.set(`${wf}\0${step}`, [wf, step]);
    const steps = [...names.values()].map(([wf, step]) => {
      const pick = pickOf(wf, step, { profile: work.profile, release: release.value });
      return [esc(wf), `<strong>${esc(step)}</strong>`, shown(pick.provider), `<code>${shown(pick.model)}</code>`, shown(pick.effort)];
    });
    const from = work.profile ? `the profile ${work.profile.id}, then the release's mapping` : "the release's mapping";
    body += steps.length
      ? `<details class="setup-fold"><summary>Every step, from ${esc(from)} ${badge(steps.length)}</summary>${table(['Workflow', 'Step', 'Provider', 'Model', 'Effort'], steps, { whole: true })}</details>`
      : '<p class="empty">The release maps no step.</p>';
  }
  return part(project, { id: 'models', title: 'Models', def: 'What each workflow step runs on: its provider, model and effort.', sources: [release, profiles, journal, doctor], body });
}

const number = (n) => (typeof n === 'number' ? n.toLocaleString('en-US', { maximumFractionDigits: 20 }) : plain(n));

// The task size's numbers in force, one per line, in a closed fold under its word.
function sizeFold({ problem, numbers }) {
  if (problem) return `; ${esc(problem)}`;
  return `<details class="about-fold"><summary>Numbers in force</summary><dl class="facts">${numbers.map((n) => `<dt>${n.name}</dt><dd>${esc(n.value)}</dd>`).join('')}</dl></details>`;
}

// DH-2883: each setting in words; its key stands beside it in small type. A setting without words shows its key alone.
const WORDS = {
  jev: 'Jev mode', modelSet: 'Model set', limits: 'Spend limits', checks: 'Checks', 'lfs.runs': 'Large files in runs', 'lfs.needs': 'Large files in runs',
  'limits.runUsd': 'Spend limit of a run', 'limits.stepUsd': 'Spend limit of a step', 'limits.dayUsd': 'Spend limit of a day',
  'limits.runTokens': 'Token limit of a run', 'limits.dayTokens': 'Token limit of a day',
  'limits.countEstimates': 'Estimated costs count as spend', 'limits.deriveStepCaps': 'Step limits follow measured costs',
  fastLane: 'Fast lane', taskSize: 'Task size', 'parallel.max': 'Builds at the same time',
  admission: 'Check before new work starts', pumpConfirm: 'Pump confirms rejected findings',
};
const settingName = (key) => (Object.hasOwn(WORDS, key) ? `<strong>${WORDS[key]}</strong> <code class="key">${esc(key)}</code>` : `<strong>${esc(key)}</strong>`);
// A limit with its unit. From these amounts on nothing reaches it, so it reads as no limit and folds its number.
const UNREACHABLE = { USD: 9999, tokens: 100_000_000_000 };
function limitText(key, value) {
  if (typeof value !== 'number') return typeof value === 'boolean' ? (value ? 'yes' : 'no') : esc(plain(value));
  const unit = /Usd$/.test(key) ? 'USD' : /Tokens$/.test(key) ? 'tokens' : '';
  const amount = `${number(value)}${unit && ` ${unit}`}`;
  return value >= UNREACHABLE[unit] ? `<details class="no-limit"><summary>practically no limit</summary>${amount}</details>` : amount;
}

// DH-2912: the Git LFS files the checks read; a long list folds behind its count.
function needsText(needs) {
  if (!needs.length) return 'left as pointers; the checks read none';
  const names = needs.map((n) => `<code>${esc(plain(n))}</code>`).join(', ');
  return needs.length > 5 ? `left as pointers, except <details class="about-fold"><summary>${needs.length} names</summary>${names}</details>` : `left as pointers, except ${names}`;
}

function settingsPart(project, { release, manifest, settings, brief }) {
  const m = obj(manifest.value);
  const hb = settings.value ? obj(settings.value) : null;
  const rows = [];
  const add = (key, html, src) => rows.push([settingName(key), html, `<span class="from">${esc(src.label)}</span>`]);
  if (manifest.value) {
    add('jev', m.jev === undefined ? 'not set' : m.jev ? 'on' : 'off', manifest);
    add('modelSet', esc(plain(m.modelSet) || 'not set'), manifest);
    const limits = Object.entries(obj(m.limits));
    if (limits.length) for (const [k, val] of limits) add(`limits.${k}`, limitText(k, val), manifest);
    else add('limits', 'not set; the defaults apply', manifest);
    add('checks', esc(m.checks === 'none' ? 'none declared' : Object.entries(obj(m.checks)).map(([k, c]) => `${k}: ${plain(c)}`).join('; ') || 'not set'), manifest);
    const lfs = plain(obj(m.lfs).runs), { needs } = obj(m.lfs);
    if (Array.isArray(needs)) add('lfs.needs', needsText(needs), manifest);
    else add('lfs.runs', { '': 'fetched in full (default)', content: 'fetched in full', pointers: 'left as pointers' }[lfs] ?? esc(lfs), manifest);
  }
  if (hb) {
    const f = fastLaneSettings(hb);
    add('fastLane', esc(f.enabled ? `on; auto selection ${f.auto ? 'on' : 'off'}` : `off (${f.reason})`), settings);
    const builder = obj(release.value).buildModels?.default;
    const size = taskSizeFacts({ ...hb, ...(typeof builder?.model === 'string' && { [BUILD_MODEL]: builder }) }, number);
    add('taskSize', `${esc(`${size.word} (${size.source})`)}${sizeFold(size)}`, !hb.taskSize && builder ? release : settings);
    const max = obj(hb.parallel).max;
    add('parallel.max', max === undefined ? `${PARALLEL_DEFAULTS.max} (default)` : esc(plain(max)), settings);
  }
  const s = obj(brief.value?.settings);
  for (const [key, words] of [['admission', { auto: 'automatic', declared: 'by a typed declaration' }], ['pumpConfirm', { true: 'on', false: 'off' }]]) {
    if (brief.pending) add(key, COMPUTING, brief);
    if (!brief.value) continue;
    const set = obj(s[key]);
    const value = plain(set.value);
    add(key, esc(`${words[value] ?? (value || 'unknown')} (${plain(set.source) || 'unknown'}${set.problem ? `: ${plain(set.problem)}` : ''})`), brief);
  }
  const body = rows.length ? table(['Setting', 'Value', 'Source'], rows) : '<p class="empty">No settings source could be read.</p>';
  return part(project, { id: 'settings', title: 'Settings', sources: [manifest, settings, brief], body });
}

// DH-2959: the space the worktrees of ended runs keep, the saved estimate, never a scan of its own.
const spacePart = (project, { space }) => part(project, { id: 'space', title: 'Worktree space', sources: [{ label: 'the saved estimate of hb clean' }],
  body: `<p>${space}</p><p class="note">Refresh the estimate in a terminal with <code>${RENEW_SPACE}</code>.</p>` });

function rolesPart(project, { start, brief }) {
  let body = '';
  if (start.pending) body += `<h3>Role holders</h3><p class="note">${COMPUTING}</p>`;
  if (brief.pending) body += `<h3>Delegations</h3><p class="note">${COMPUTING}</p>`;
  if (start.value) {
    const named = obj(start.value.named);
    const rows = ['owner', 'po', 'coordinator', 'implementer'].map((role) => [`<strong>${role}</strong>`, list(named[role]).map((n) => `<code>${esc(plain(n))}</code>`).join(' ') || '<span class="none">nobody named</span>']);
    body += `<h3>Role holders</h3>${table(['Role', 'Holders (open tasks and role defaults)'], rows)}`;
    if (plain(start.value.coordinatorDefault)) body += `<p class="note">Coordinator default for new tasks: <code>${esc(start.value.coordinatorDefault)}</code></p>`;
  }
  if (brief.value) {
    const all = list(brief.value.delegations).slice().reverse();
    // DH-1752: the delegations fold behind their count.
    body += all.length
      ? `<details class="setup-fold"><summary>Delegations ${badge(all.length)}</summary>${table(['Role', 'Delegate', 'Delegator', 'Scope', 'Recorded'], all.map((d) => [`<strong>${esc(plain(d?.role))}</strong>`, `<code>${esc(plain(d?.delegate))}</code>`, `<code>${esc(plain(d?.actor))}</code>`, esc(plain(d?.scope)), esc(when(d?.at))]), { whole: true })}</details>`
      : `<h3>Delegations ${badge(0)}</h3><p class="empty">No delegation is recorded on the ledger.</p>`;
  }
  return part(project, { id: 'roles', title: 'Roles and delegations', sources: [start, brief], body });
}

const CONTENTS = [['work', 'How your work runs'], ['accounts', 'Accounts and keys'], ['models', 'Models'], ['profiles', 'Run profiles'], ['release', 'Release'], ['components', 'Components'], ['settings', 'Settings'], ['space', 'Worktree space'], ['roles', 'Roles']];

// The Setup view's body for one project; `readers` are SETUP_READERS with a test's own over them.
async function setupView(project, readers, signal, now) {
  const read = await loadSetup(project, readers, signal, now);
  const doctor = doctorSource(project, now);
  const start = scriptSource(project, 'start', START, now);
  const brief = scriptSource(project, 'brief', BRIEF, now);
  const waiting = [doctor, start].filter((s) => s.pending);
  const updates = readers.updates ? await readers.updates() : null;
  const env = readers.env ?? {};
  const work = howWorkRuns({ rows: read.journal.value ?? [], roster: doctor.value?.profiles, profiles: read.profiles.value ? list(obj(read.profiles.value).profiles) : null,
    release: read.release.value, env, accounts: (provider) => signedIn(doctor, provider), pending: Boolean(doctor.pending) });
  const change = readers.releaseChange?.(project);
  const warning = change && !change.global
    ? `<p class="release-banner" id="setup-release" role="status">Release <code>${esc(change.active)}</code> is active. Setup shows the startup snapshot. To refresh, stop the dashboard and run <code>${esc(change.command)}</code>.</p>`
    : '';
  // DH-2883: the one list of repairs, and why it may be incomplete. `known` is false while what the work needs is not known.
  const failed = [doctor, read.release, read.profiles, read.journal].find((s) => s.problem);
  const why = doctor.pending ? `${DOCTOR_NAME} is still being read`
    : failed ? `${failed === doctor ? DOCTOR_NAME : failed.label} could not be read`
      : doctor.value.profiles?.status === 'unavailable' ? 'the provider profiles could not be read' : '';
  const gap = why || (doctor.value.nextSteps ? '' : `${DOCTOR_NAME} gave no list of steps`);
  const repairs = repairsOf(doctor.value, work);
  const all = { ...read, doctor, start, brief, updates, env, work, change, repairs, known: !why, space: await worktreeSpace(project.dir, now) };
  const parts = [workPart, accountsPart, modelsPart, profilesPart, releasePart, componentsPart, settingsPart, spacePart, rolesPart].map((render) => render(project, all));
  return `<h1>Setup</h1>${howLink(project.key, 'setup', 'setup')}
${firstLine(project, repairs, gap && { pending: Boolean(doctor.pending), why: gap }, doctor)}
${whereLine(project, read.origin.value)}
${warning}<nav class="setup-contents" aria-label="Setup sections">${CONTENTS.map(([id, label]) => `<a href="#${id}">${label}</a>`).join('')}</nav>
${waiting.length ? `${REFRESH}${waitingFor('Some parts are still being computed', { since: Math.min(...waiting.map((s) => s.since)), now, cls: 'note' })}\n` : ''}<div class="setup">
${parts.map((p) => p.html).join('\n')}
${sourcesFold(project, parts)}
</div>`;
}

// DH-1857: Chromatic Motion. The parts are glass panels, each with a light streak along its top edge in its own hue of
// the chroma spectrum, so the long page travels from cyan through violet and magenta down to amber, a horizon at dusk.
// Where scroll timelines exist and motion is welcome, each part comes into focus as it enters (odd ones rising, even
// ones converging from a colour split) and its streak draws in from alternate sides. Each ends 220 px (the streak
// 360 px) into the part or once the part is fully in, whichever comes first, so a tall part is never read blurred and
// the last part finishes too. The streak follows the part's own timeline, since a view() on ::before would follow the
// 2 px line. A contents pill whose part is the page's target is the current one.
// The container rule names its element: view styles reach every page, and the Setup icon carries the class setup too.
const SETUP_STYLE = `
div.setup{display:grid;gap:18px}
.setup-where{margin:0 0 12px;font-size:var(--text-sm);color:var(--muted);overflow-wrap:anywhere}
.setup-where code{font:var(--text-xs) var(--font-mono)}
.setup-contents{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 16px}
.setup-contents a{padding:5px 14px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--glass);box-shadow:var(--glass-hi);font-size:var(--text-sm);font-weight:600;color:var(--accent);text-decoration:none;transition:background .25s var(--ease),box-shadow .25s var(--ease),color .25s}
.setup-contents a:hover{background:var(--chroma-soft),var(--glass);color:var(--text);box-shadow:var(--glow)}
.main:has(#work:target) .setup-contents a[href='#work'],.main:has(#accounts:target) .setup-contents a[href='#accounts'],.main:has(#models:target) .setup-contents a[href='#models'],.main:has(#profiles:target) .setup-contents a[href='#profiles'],.main:has(#release:target) .setup-contents a[href='#release'],.main:has(#components:target) .setup-contents a[href='#components'],.main:has(#settings:target) .setup-contents a[href='#settings'],.main:has(#space:target) .setup-contents a[href='#space'],.main:has(#roles:target) .setup-contents a[href='#roles']{background:var(--chroma-soft),var(--glass);border-color:color-mix(in srgb,var(--chroma-2) 50%,transparent);color:var(--text)}
.setup-part{position:relative;margin:0;padding:20px 22px;min-width:0;background:radial-gradient(70% 160px at 0 0,color-mix(in srgb,var(--hue) 11%,transparent),transparent),var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg);box-shadow:var(--shadow),var(--glass-hi);transition:border-color .4s,box-shadow .4s}
.setup-part::before{content:"";position:absolute;top:-1px;left:22px;right:22px;height:2px;border-radius:var(--radius-sm);background:linear-gradient(90deg,transparent,var(--hue) 22%,var(--hue) 78%,transparent);pointer-events:none}
.setup-part:target{border-color:color-mix(in srgb,var(--hue) 55%,transparent);box-shadow:var(--lift),var(--glow),var(--glass-hi)}
.setup>#work{--hue:var(--chroma-3)}.setup>#accounts{--hue:color-mix(in srgb,var(--chroma-3) 57%,var(--chroma-2))}.setup>#models{--hue:color-mix(in srgb,var(--chroma-3) 14%,var(--chroma-2))}.setup>#profiles{--hue:color-mix(in srgb,var(--chroma-2) 71%,var(--chroma-1))}
.setup>#release{--hue:color-mix(in srgb,var(--chroma-2) 29%,var(--chroma-1))}.setup>#components{--hue:color-mix(in srgb,var(--chroma-1) 86%,var(--chroma-4))}.setup>#settings{--hue:color-mix(in srgb,var(--chroma-1) 43%,var(--chroma-4))}.setup>#space{--hue:color-mix(in srgb,var(--chroma-1) 21%,var(--chroma-4))}.setup>#roles{--hue:var(--chroma-4)}
.part-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 14px;margin:0 0 14px}
.part-head h2{margin:0;font-size:var(--text-lg);letter-spacing:-.01em}
.part-head>.how-link{margin:0 auto 0 -6px}
.setup .part-def{margin:0 0 14px;font-size:var(--text-md);color:var(--muted)}
.setup-first{margin:0 0 12px}
.setup-verdict{margin:0;font-size:var(--text-md)}
.setup-verdict .gave{font-size:var(--text-sm);color:var(--muted)}
.setup-first code{font:var(--text-xs) var(--font-mono);overflow-wrap:anywhere}
.setup-problems{margin:8px 0 0;padding:10px 14px 10px 30px;border:1px solid color-mix(in srgb,var(--warn) 22%,transparent);border-radius:var(--radius);background:var(--warn-bg);color:var(--warn);font-size:var(--text-sm);overflow-wrap:anywhere}
.setup-problems li+li{margin-top:4px}
.setup-problems .who{font-weight:600}
.hand-over button{min-height:28px;padding:0 var(--space-3);border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--panel);color:var(--text);font:inherit;font-size:var(--text-xs);cursor:pointer}
.hand-over button:hover{border-color:var(--accent)}
.hand-text:not([hidden]){display:block;margin:var(--space-2) 0;white-space:pre-wrap;color:var(--text)}
.setup .to-repair{display:block;margin-top:3px;font-size:var(--text-xs);font-weight:600;color:var(--warn)}
.setup .key{font-size:var(--text-xs);color:var(--muted)}
.setup .no-limit>summary,.more-rows>summary{cursor:pointer}
.setup .no-limit{display:inline-block;vertical-align:top}
.more-rows{display:none}
.more-rows>summary{padding:9px 14px;font-size:var(--text-sm);font-weight:600;color:var(--accent)}
.guide-link,.guide-missing{display:block}
.guide-link{color:var(--accent);text-decoration:none}
.guide-link:hover{text-decoration:underline}
.guide-missing{color:var(--muted)}
.setup h3,.setup .setup-fold>summary,.setup .setup-sources>summary{display:flex;align-items:center;gap:6px;margin:20px 0 8px;font-size:var(--text-xs);text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.setup .setup-fold>summary,.setup .setup-sources>summary{display:list-item;cursor:pointer;font-weight:600;transition:color .2s}
.setup .setup-fold>summary:hover,.setup .setup-sources>summary:hover{color:var(--text)}
.setup>.setup-sources{padding:12px 22px;background:var(--glass);border:1px solid var(--glass-line);border-radius:var(--radius-lg)}
.setup>.setup-sources>summary{margin:0}
.setup>.setup-sources[open]>summary{margin-bottom:12px}
.setup h3 .badge,.setup .setup-fold>summary .badge{margin-left:2px}
.setup .facts{margin:12px 0 0;row-gap:6px}
.setup-table-wrap{container-type:inline-size;overflow-x:auto;border:1px solid var(--glass-line);border-radius:var(--radius);background:var(--glass)}
table.setup-table{width:100%;border-collapse:collapse;font-size:var(--text-sm)}
table.setup-table th,table.setup-table td{padding:9px 14px;text-align:left;vertical-align:top;border-bottom:1px solid var(--glass-line);overflow-wrap:break-word;word-break:normal}
table.setup-table thead th{padding-top:11px;font-size:var(--text-xs);font-weight:600;color:var(--muted)}
table.setup-table tbody tr{transition:background .2s}
table.setup-table tbody tr:hover{background:var(--glass-2)}
table.setup-table tbody tr:last-child>*{border-bottom:0}
.setup code{font:var(--text-xs) var(--font-mono);overflow-wrap:anywhere}
.setup p code,.setup dd code{padding:1px 6px;border:1px solid var(--glass-line);border-radius:var(--radius-sm);background:var(--glass-2)}
table.setup-table code{overflow-wrap:normal;white-space:nowrap}
.setup code.route-ref{display:inline-block;min-width:14ch;white-space:normal;overflow-wrap:anywhere}
.setup .auth .type{white-space:nowrap}
.setup .sub{display:block;margin-top:3px;font-size:var(--text-xs)}
@container (max-width:620px){table.setup-table thead{display:none}table.setup-table,table.setup-table tbody,table.setup-table tr,table.setup-table td{display:block}table.setup-table tr{padding:8px 0;border-bottom:1px solid var(--glass-line)}table.setup-table tbody tr:last-child{border-bottom:0}table.setup-table td{padding:3px 14px;border-bottom:0}table.setup-table td[data-label]::before{content:attr(data-label);margin-right:8px;font-size:var(--text-xs);font-weight:600;color:var(--muted)}table.setup-table code{white-space:normal;overflow-wrap:break-word}.more-rows{display:block}.setup-table-wrap:has(>.more-rows:not([open])) tbody tr:nth-child(n+6):not(:has(.state.bad,.to-repair)){display:none}}
.setup .state{display:inline-flex;align-items:center;gap:6px;padding:1px 10px;border:1px solid var(--glass-line);border-radius:var(--radius-pill);background:var(--glass-2);color:var(--muted);font-size:var(--text-xs);font-weight:600;white-space:nowrap}
.setup .state.ok{border-color:transparent;background:var(--state-ok-bg);color:var(--state-ok)}
.setup .state.bad{border-color:transparent;background:var(--warn-bg);color:var(--warn)}
.setup .state.ok::before,.setup .state.bad::before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:currentColor;box-shadow:0 0 0 3px color-mix(in srgb,currentColor 22%,transparent)}
.setup .none,.setup .from,.setup .note{color:var(--muted)}
.setup .from{font-size:var(--text-xs)}
.setup .about-fold{margin:4px 0 0;font-size:var(--text-xs)}
.setup .about-fold>summary{cursor:pointer;color:var(--muted);font-weight:600}
.setup .about-fold>summary:hover{color:var(--text)}
.setup .about-fold .facts{margin-top:6px;font-size:var(--text-sm)}
.setup .about{min-width:260px;max-width:560px;margin:6px 0 0;padding:8px 10px;border-radius:var(--radius-sm);background:var(--glass-2);font-size:var(--text-xs);font-weight:400;white-space:normal}
.setup .about dt{margin:4px 0 0;font-weight:600;color:var(--muted)}
.setup .about dt:first-child{margin-top:0}
.setup .about dd{margin:0}
.setup .note{margin:12px 0 0;font-size:var(--text-sm)}
.setup .note+.setup-table-wrap{margin-top:var(--space-2)}
@media (max-width:760px){.setup-part{padding:16px}.setup-part::before{left:16px;right:16px}.setup>.setup-sources{padding:12px 16px}}
@keyframes cm-converge{from{opacity:0;transform:translate3d(0,14px,0);filter:blur(4px);text-shadow:-6px 0 var(--ca-1),6px 0 var(--ca-2)}}
@media (prefers-reduced-motion: no-preference){@supports (animation-timeline: scroll()){
.setup-part{view-timeline:--cm-part block;animation:hb-reveal linear both;animation-timeline:view();animation-range:entry 0% entry min(220px,100%)}
.setup-part:nth-child(even){animation-name:cm-converge}
.setup-part::before{transform-origin:0 50%;transform:scaleX(0);animation:hb-grow linear both;animation-timeline:--cm-part;animation-range:entry 0% entry min(360px,100%)}
.setup-part:nth-child(even)::before{transform-origin:100% 50%}
}}
`;

// DH-1231's Setup view: it reads the ledger through the page's verified task script. The route context's `setup` holds
// a caller's own readers, so a test supplies fixtures; `signal` is the page's stop, which ends the reads' children.
export const SETUP_VIEW = {
  id: 'setup', label: 'Setup', manual: 'setup', keepOnSwitch: true, style: SETUP_STYLE,
  icon: '<svg class="icon setup" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6"/><circle cx="10" cy="4.5" r="1.5"/><circle cx="6" cy="11.5" r="1.5"/></svg>',
  help: "<strong>Setup</strong> says first, read-only, whether anything needs repair, then how your work runs and how the harness is set up. The first line reads Nothing needs repair, or how many things do, and lists each one once: what is wrong, whether a person or an agent repairs it, and the step. Copy for an agent copies a text you can hand to your agent, with the project, the fault, the step and the check. It joins what hb doctor reports with what stops a job. Beside it stands how many warnings hb doctor gave; most need nothing, and the command prints them. While hb doctor is being read, or when it cannot be read, the line says that it is not known yet or not known. How your work runs has one line per job (Building, Reviewing, Fixing, Grooming and Settling findings) with its provider, model, effort, the account or key it signs in with and a ready or problem sign. The profile runs use is the one the newest run in the project's run journal names, else the roster's default when runs can select one; with neither, runs use the release's own mapping. A job's pick comes from that profile's mapping, else the release's mapping, else the release default, which Models labels for steps not listed. Accounts and keys lists the accounts hb signs in with and, in a table of their own, the keys, each with what needs it. A key is present; not set, in amber, when this project's work needs it now; or not set, not used, in grey, when it does not. Run profiles lists each profile's routes (an API key or a CLI sign-in), whether each is ready, and marks the profile recent runs use and the default; an API key is named key found or key not found, as hb ui finds it in the environment it was started in, which does not prove API access; hover the label for what it means for runs. Under the table, Next ready fallback names the first profile after the default whose routes are all ready, not held by a quota reset and not on the default's own account, and why each one before it was skipped; it is advice only, and a run uses it only when started with --profile. "
    + 'The words: a <dfn>job</dfn> is a kind of work a run does, such as building or reviewing, done by one workflow step. A <dfn>provider</dfn> is the service whose model does a step, such as claude, codex or pi. A <dfn>model</dfn> is the AI model the provider runs for a step, such as opus or sonnet. An <dfn>effort</dfn> is how hard the model thinks on a step, from low to high. An <dfn>account or key</dfn> is how hb signs in to a provider: an account signed in on this machine, or a key set in its environment. A <dfn>profile</dfn> is a named setup a run can choose, with its own accounts, keys and models. '
    + "Every time reads like 14 Dec 2026, 19:14 UTC. It is read when the page starts and kept until it restarts; a recent hb doctor result is reused across a restart. While hb doctor or the roles are still being read, a sliding bar, a clock of how long the read has run and a countdown to the next look show at the top and in each place that waits for hb doctor, and the page reloads itself every 5 seconds. Updates on GitHub, under Release, says whether the hb source checkout's GitHub origin has a newer release or newer source: the page checks it at most once a day, only after 15 minutes with no runs in progress in the named projects, and every page reads the stored answer; when the lookup needs sign-in it says how to check by hand. Under Components, a sign names what the first line lists for that part, such as a version other than the pinned one. Under Settings, each setting reads in words with its key beside it; a limit so high that nothing reaches it reads practically no limit, and opens to its number. Worktree space says how many worktrees successful and failed runs keep, how much space they take, how old that saved estimate is, and the command that renews it. On a phone, a long table shows its first rows and every row with a sign; the line under it opens the rest. The view changes no setting and never shows a key's value.",
  route: ({ project, parts, setup, signal, ctx }) => {
    if (parts[2] !== 'setup' || parts.length !== 3) return null;
    if (project.error) return errorView(project, project.error);
    if (project.remote) return `<h1>Setup</h1>${howLink(project.key, 'setup', 'setup')}<p class="empty">${ONLY_THERE} This project was opened by its address, so its setup is not on this computer.</p>`;
    return setupView(project, { ...SETUP_READERS, ...setup }, signal, ctx?.now ?? Date.now());
  },
};
