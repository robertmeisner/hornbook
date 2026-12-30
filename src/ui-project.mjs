// The hb ui page's project reading (DH-1278): each named project is resolved and refused by name before any server
// starts, and its ledger is read through that project's verified task script, pinned to one ledger revision until the
// page reads a newer one in the background (DH-1399).
import fs from 'node:fs';
import path from 'node:path';
import { runRoute } from './task-branch.mjs';
import { commonDir, lastFetch } from '../components/backlog/lib/cache.mjs';
import { fetchLedger, git, refs, staleRefs, tip } from '../components/backlog/lib/ledger.mjs';
import { builderRoot } from './identity.mjs';
import { MANIFEST_NAMES, assertStoreSeparate, manifestPath } from './names.mjs';
import { readActive } from './project.mjs';
import { projectBrand } from './ui-brand.mjs';
import { answerInChild } from './ui-own-runs.mjs';
import { dropLessons } from './ui-improvements.mjs';
import { adoptAside, aside, dropAside, dropReads, readSync, verifyScript } from './ui-reads.mjs';
import { hasStore, storeOf, transport } from './ui-remote-git.mjs';
import { readJson, sha256, userHome } from './util.mjs';

// DH-1024: a project's manifest may add entries to the page menu, each validated here before any server starts, so
// every URL the page names keeps the loopback root shape.
function menuEntries(dir, manifest, ui) {
  const at = `${dir}: its ${manifest}`;
  if (ui === undefined) return [];
  if (!ui || typeof ui !== 'object' || Array.isArray(ui) || (ui.menu !== undefined && !Array.isArray(ui.menu))) {
    throw new Error(`${at} ui must be an object holding a menu array`);
  }
  return (ui.menu ?? []).map((entry, i) => {
    const named = `${at} ui.menu entry ${i + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${named} must be an object with title and url`);
    if (typeof entry.title !== 'string' || !entry.title.trim()) throw new Error(`${named} needs a nonempty title`);
    let url;
    try { url = new URL(entry.url); } catch { throw new Error(`${named} url must be http://127.0.0.1:<port>/`); }
    const reason = url.protocol !== 'http:' ? `the scheme is ${url.protocol.slice(0, -1)}`
      : url.username || url.password ? 'credentials are not allowed'
        : url.hostname !== '127.0.0.1' ? `the host is ${url.hostname}`
          : !url.port ? 'the port is missing'
            : url.pathname !== '/' || url.search || url.hash ? 'only the root path is allowed'
              : null;
    if (reason) throw new Error(`${named} url must be http://127.0.0.1:<port>/ (${reason})`);
    return { title: entry.title, url: `${url.origin}/` };
  });
}

// Every named path is resolved and refused by name before any server starts: not a harness project, an unreadable or
// nameless manifest, an invalid ui.menu entry, no active release, or the same project named twice.
export function resolveProjects(named, cwd) {
  const seen = new Set();
  return (named.length ? named : ['.']).map((given) => {
    const dir = path.resolve(cwd, given);
    let real = dir;
    try { real = fs.realpathSync(dir); } catch { /* a missing folder has no manifest and is refused below */ }
    if (seen.has(real)) throw new Error(`${dir} is named twice; name each project once`);
    seen.add(real);
    assertStoreSeparate(dir, userHome());
    const manifest = manifestPath(dir);
    if (!fs.existsSync(manifest)) throw new Error(`${dir} is not a harness project: it has no ${MANIFEST_NAMES.join(' or ')}`);
    let parsed;
    try { parsed = readJson(manifest); } catch (e) { throw new Error(`${dir}: its ${path.basename(manifest)} cannot be read (${e.message})`); }
    if (typeof parsed?.name !== 'string' || !parsed.name.trim()) throw new Error(`${dir}: its ${path.basename(manifest)} names no project (name is missing)`);
    const menu = menuEntries(dir, path.basename(manifest), parsed.ui);
    let release;
    try { release = readActive(dir).release; } catch (e) { throw new Error(`${dir}: its active release cannot be read (${e.message})`); }
    if (!release) throw new Error(`${dir} has no active release; run hb apply there first`);
    return { dir, name: parsed.name, release, menu, brand: projectBrand(real, parsed.ui?.brand) };
  });
}

// A project key is the manifest name made URL-safe and made unique when two projects share a name. DH-1653: the shown
// `name` of a manifest name two projects share (case-insensitive, trimmed) adds the folder's basename, or its full path
// when the basenames clash too; `manifestName` keeps the manifest's name.
// DH-3071: `remotes` are addresses. Each becomes a project of the same list, read from hb's private store for it.
export function assignKeys(projects, remotes = []) {
  const fold = (text) => text.trim().toLowerCase();
  const clashes = (p, by) => projects.filter((q) => fold(q.name) === fold(p.name) && (!by || by(q) === by(p))).length > 1;
  const labels = projects.map((p) => (!clashes(p) ? p.name : `${p.name.trim()} (${clashes(p, (q) => path.basename(q.dir)) ? p.dir : path.basename(p.dir)})`));
  const used = new Set();
  const unique = base => {
    let key = base;
    let n = 2;
    while (used.has(key.toLowerCase())) key = `${base}-${n++}`;
    used.add(key.toLowerCase());
    return key;
  };
  for (const [i, project] of projects.entries()) {
    project.key = unique(project.name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'project');
    Object.assign(project, { manifestName: project.name, name: labels[i] });
  }
  for (const address of remotes) transport(address);
  // A backlog that a named folder reads from exactly this address stands in the list once, as that folder.
  const own = new Set(remotes.length ? projects.map((p) => backlogAddress(p.dir)) : []);
  // Keep the address out of the switcher and every view. A remote's key is available before its first read.
  const direct = [...new Set(remotes)].filter((address) => !own.has(address)).map(address => {
    const id = sha256(address).slice(0, 10);
    const location = address.replace(/^(?:\w+:\/\/[^/]*\/|[^/]+:)/, '');
    const base = path.posix.basename(location).replace(/\.git$/i, '');
    const name = /^[a-z0-9][\w.-]{0,62}$/i.test(base) ? base : `Remote ${id}`;
    const project = { remote: true, key: unique(`remote-${id}`), name, dir: storeOf(address), release: null, menu: [], ledger: null, done: [], reading: {}, ...waitsOf({}) };
    // Not enumerable, so no copy of the project and nothing written from it carries the address.
    return Object.defineProperty(project, 'address', { value: address });
  });
  const names = new Set(labels.map(fold));
  const bases = direct.map(p => fold(p.name));
  for (const p of direct) {
    const base = p.name;
    if (names.has(fold(base)) || bases.indexOf(fold(base)) !== bases.lastIndexOf(fold(base))) {
      p.name = `${base} (${p.key.slice(7, 13)})`;
    }
    let n = 2;
    while (names.has(fold(p.name))) p.name = `${base} (${n++})`;
    names.add(fold(p.name));
  }
  return [...projects, ...direct];
}

// The address a checkout's route reads its backlog from, or null.
export function backlogAddress(dir) {
  try { return git(dir, ['remote', 'get-url', runRoute(dir).alias], { allowFail: true }).out || null; } catch { return null; }
}

// DH-1653: the identity of the backlog a checkout reads: the root commits of its ledger tip and the URL of the remote its
// route reads, so clones of one remote share it and another remote differs. Empty when either cannot be read. It stays in
// memory and is never shown, since a URL can carry credentials.
export function backlogIdentity(dir) {
  try {
    const route = runRoute(dir);
    staleRefs(dir);
    const at = tip(dir, route);
    const roots = at ? git(dir, ['rev-list', '--max-parents=0', at], { allowFail: true }) : null;
    const url = backlogAddress(dir);
    return roots?.ok && roots.out && url ? `${roots.out.split('\n').sort().join(' ')} ${url}` : '';
  } catch { return ''; }
}

// DH-3116: where every fetched branch but hb's own stands. A task's stage follows from the integration branches too, so
// the page reads again when one moved and the ledger did not. A listing that fails counts as no move.
// shortcut: a move of any other branch somebody fetched counts too, ask the ledger for its branches if that reads too often.
function branchesOf(project) {
  if (project.remote) return undefined;
  try {
    const route = runRoute(project.dir), all = route.ref(''), own = route.ref('hb/');
    return [...refs(project.dir, route)].filter(([ref]) => ref.startsWith(all) && !ref.startsWith(own)).join('\n');
  } catch { return project.branches; }
}

// The native read: refreshes the project's ledger and takes one pinned revision from `hb task report --json`; the views
// read that revision through the same verified script (src/ui-reads.mjs). `now` (the page clock, ISO) sets the report's
// 24-hour window, whose accepted tasks are its `done`.
export function loadProject(project, now) {
  verifyScript(project);
  fetchLedger(project.dir, runRoute(project.dir));
  const report = readSync(project, ['report', ...(now ? ['--now', now] : [])]);
  if (!report?.ledger) throw new Error('its report named no ledger revision');
  project.ledger = report.ledger;
  project.backlog = backlogIdentity(project.dir);
  Object.assign(project, waitsOf(report));
  project.done = report.done ?? [];
}

// DH-1578: the page's start: verifies the script and pins a ledger tip, so the page listens and Tasks reads its list
// before the start report (startReport) answers. The report's data stays empty until then. DH-2982: it pins the tip
// fetched last and returns when that was (epoch ms, 0 when unknown), so a remote that does not answer never keeps the
// page closed; fetchAside then reads the remote. Without a fetched tip it fetches one first and returns null.
// DH-3071: a project opened by its address has no revision here before its first reading; it is then left without one.
// DH-3116: which backlog it is stands on the project also when its script is refused. Without `fetch`, for a retry while
// the page answers, a project without a fetched tip is refused instead.
export function pinProject(project, { fetch = true } = {}) {
  if (project.remote) {
    const ledger = ledgerTip(project);
    if (!ledger) return null;
    Object.assign(project, { ledger, backlog: project.key });
    return fetchedAt(project);
  }
  project.backlog = backlogIdentity(project.dir);
  verifyScript(project);
  const kept = ledgerTip(project);
  const ledger = kept ?? (fetch ? fetchLedger(project.dir, runRoute(project.dir)) : null);
  if (!ledger) throw new Error('its ledger has no revision to read');
  if (!kept) project.backlog = backlogIdentity(project.dir);
  Object.assign(project, { ledger, branches: branchesOf(project), ...waitsOf({}), done: [] });
  return kept ? fetchedAt(project) : null;
}
// When hb last fetched the project's ledger, in any process (epoch ms, 0 when unknown).
export const fetchedAt = (project) => lastFetch(commonDir(project.dir), runRoute(project.dir).key) ?? 0;

// DH-2982: fetches the project's ledger in a child process. hb's limits end a silent remote within about a minute; the
// bound here is for a hung child, far above a slow transfer that still moves.
const FETCH_MS = 15 * 60000;
// DH-3071: of a project opened by its address `beside` asks for its recorded runs and documents, after its backlog. The
// address goes along in the environment, as other users of the computer can read the arguments of a program.
export const fetchAside = (project, { signal, beside }) =>
  answerInChild(path.join(builderRoot, 'src/ui-fetch-child.mjs'), { dir: project.dir, beside }, { ...(project.address && { env: { HB_UI_ADDRESS: project.address } }), ms: FETCH_MS, key: 'fetched', what: 'the backlog fetch', signal });

// DH-1578: the page's start report, read by `read` (a child process of its own, never the project's worker, so the Tasks
// list read never queues behind it). On the pinned revision the project takes its waiting items and done list; on another
// revision it moves there as a refresh does (moveTo). Returns the project's revision; a failure throws.
export async function startReport(project, { read, now, warm, idle }) {
  const branches = branchesOf(project);
  const report = await read(project, ['report', '--no-fetch', ...(now ? ['--now', now] : [])]);
  if (!report?.ledger) throw new Error('its report named no ledger revision');
  if (report.ledger !== project.ledger) return moveTo(project, report, { branches, warm, idle });
  Object.assign(project, waitsOf(report), { done: report.done ?? [] });
  return project.ledger;
}

// DH-1318: the report's waiting items, split once for every view: `needsYou` holds what waits on a person (an item with
// no `person` flag, from an older task script, counts as one), `agentQueue` what waits on an agent.
export function splitWaiting(items) {
  return { needsYou: items.filter((i) => i.person !== false), agentQueue: items.filter((i) => i.person === false) };
}
// DH-2984: the same with `waiting`, the delivered tasks whose check after the landing waits for its time (none from an
// older task script): they wait on nobody, so no list and no count of what waits on somebody holds them. DH-3081: and
// `claims`, the tasks in work with who holds each and since when.
const waitsOf = (report) => ({ ...splitWaiting(report.needsYou ?? []), waiting: report.waiting ?? [], claims: report.claims ?? [] });

// DH-1399: the project's local ledger tip, with no fetch. The ref listing is read afresh, because refs() keeps one
// listing per process and other hb commands move the ref while the page runs.
export function ledgerTip(project) {
  if (project.remote && !hasStore(project.dir)) return null;
  staleRefs(project.dir);
  return tip(project.dir, runRoute(project.dir));
}

// DH-1399: when the tip `tipOf(project)` differs from the pinned revision, reads the report at the local tip and warms
// the views on a copy of the project that carries the new revision and shares the kept reads and the reader; once no
// request is in flight (`idle`), the new revision replaces the old one in one step and the old revision's reads are
// dropped. Returns the new revision, or null when there is none. A failure throws and leaves the old views answering.
// DH-2984: a wait that ended moves its task among those that wait on somebody without a new revision, so the report alone
// is read again then, once per end.
// DH-3116: when an integration branch moved and the ledger did not, everything is read again at the same revision.
export async function refreshProject(project, { tipOf, read, now, warm, idle }) {
  const at = tipOf(project);
  const branches = branchesOf(project), moved = branches !== project.branches;
  const ended = (project.waiting ?? []).some((w) => Date.parse(w.until) <= (now ? Date.parse(now) : Date.now()));
  if (!at || (at === project.ledger && !moved && !ended)) return null;
  // A second worker left from an earlier refresh still answers from the branches it saw then.
  if (moved) dropAside(project);
  // DH-1567: the refresh reads through the project's second worker, so the page's own reads never wait behind it.
  const report = await read(aside(project), ['report', ...(project.remote ? ['--no-fetch'] : []), ...(now ? ['--now', now] : [])]);
  if (!report?.ledger) throw new Error('its report named no ledger revision');
  if (report.ledger === project.ledger && !moved) {
    Object.assign(project, waitsOf(report));
    return null;
  }
  return moveTo(project, report, { branches, warm, idle });
}

// Warms the views on a copy of the project that carries the report's revision and shares the kept reads, then, once no
// request is in flight, moves the project to that revision in one step and drops the old revision's reads. At the same
// revision the reads carry the same names, so the copy starts with none and the project takes its own.
async function moveTo(project, report, { branches, warm, idle }) {
  project.reads ??= new Map();
  const same = report.ledger === project.ledger;
  const next = aside(project, { ...(same && { reads: new Map() }), ledger: report.ledger, ...waitsOf(report), done: report.done ?? [], decisionData: null });
  await warm(next);
  await idle();
  const old = project.ledger;
  Object.assign(project, { ledger: next.ledger, branches, reads: next.reads, needsYou: next.needsYou, agentQueue: next.agentQueue, waiting: next.waiting, claims: next.claims, done: next.done, decisionData: null });
  adoptAside(project);
  if (!same) dropReads(project, old);
  dropLessons(project, old);
  return project.ledger;
}

// The native selected-project read: the same verified script, refresh and pinned revision the page uses.
export function readProject(project) {
  const one = { dir: project };
  loadProject(one);
  return { ledger: one.ledger, needsYou: one.needsYou, agentQueue: one.agentQueue };
}
