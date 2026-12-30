// The run lists of every Archon home a project uses: read, saved between reads and merged into one.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listedRow, ownRuns } from './own-runs.mjs';
import { exists, git, readJson, writeJsonAtomic } from './util.mjs';
import { ENGINE_DIR, LEGACY_ENGINE, boundBin, boundHome, engineHome, engineHomes, withArchonHome } from './archon-home.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { statePath } from './names.mjs';
import { repositoryOf } from './task-launch.mjs';
import { activeRelease, archonBinFor, archonEnv, archonJson, archonTry, engineBinFor, engineUsed, recordedRuns, runHomeFor, tryAnswer } from './archon.mjs';
import { ABANDON_EFFECT, releaseCommand } from './run-cancel.mjs';

// The homes one run-list read asks, each with the binary that can read it: the selected engine's home first, then every
// other created home whose engine has a binary here. DH-1693: `named` adds the homes a caller names (the homes the
// project's run journal records its launches under, such as a project's own ARCHON_HOME), each read with the binary of
// the engine its folder names (`<base>/hornbook-engines/<version>`, else the legacy engine).
function listingEntries(project, release, named = []) {
  const rel = release !== undefined ? release : activeRelease(project);
  const version = rel?.tools?.archon?.version;
  const home = boundHome() ?? engineHome(version);
  const entries = [{ home, version, bin: boundBin() ?? archonBinFor(rel), selected: true }];
  for (const h of engineHomes()) {
    if (h.home === home) continue;
    const bin = engineBinFor(project, h.version);
    if (bin && exists(h.home)) entries.push({ ...h, bin, selected: false });
  }
  for (const h of named) {
    const at = path.resolve(h);
    if (entries.some((e) => path.resolve(e.home) === at) || !exists(at)) continue;
    const v = path.basename(path.dirname(at)) === ENGINE_DIR ? path.basename(at) : LEGACY_ENGINE;
    const bin = engineBinFor(project, v);
    if (bin) entries.push({ home: at, version: v, bin, selected: false, named: true });
  }
  return entries;
}
export const listArgs = (limit) => ['workflow', 'runs', '--limit', String(limit), '--json'];
export const listEnv = (entry) => ({ ...archonEnv(entry.version), ARCHON_HOME: entry.home });
// An uncreated home, or one this project never used, adds no rows; the selected engine's home and a named one always count.
const usedListings = (project, listed) => listed.filter((e) => e.selected || e.named || engineUsed(project, e.home, e.version, e.listing));
// A run list is bounded: killed at this, which fails it.
export const LIST_MS = 120000;

// DH-1500: an unselected home is answered from the listing saved at its last live read while its marks (the mtimes of each
// workspace's run, worktree and log folders, and its database's) are unchanged and every saved run is finished. Reading an
// old engine's home costs seconds and starts its background server, so an idle one is read once, not on every list.
const FINISHED = new Set(['completed', 'failed', 'cancelled']);
const SAVED_LISTINGS = 'engine-listings.json';
// DH-2584: the whole lists of the older homes with the folders their projects are registered under (readWhole). Its name
// starts like the file above, so the ignore line of that file covers it.
const SAVED_WHOLE = `${SAVED_LISTINGS}.whole`;
// DH-2794: Archon writes every change of a run, a resume included, into the home's database or first into the log beside
// it, and a read changes neither: their sizes and times are marks. An empty log is none, since a reader can create one.
// null: no saved list may answer. Windows shows a file's right time only once its writer has closed it, so there a log
// that holds something proves nothing.
const DATABASE = 'archon.db';
function databaseMarks(home, platform) {
  try {
    // SQLite keeps the log beside the file a link leads to.
    const db = fs.realpathSync(path.join(home, DATABASE));
    const log = fs.statSync(`${db}-wal`, { throwIfNoEntry: false });
    const { size, mtimeMs } = fs.statSync(db);
    if (!log?.size) return [[DATABASE, size, mtimeMs]];
    return platform === 'win32' ? null : [[DATABASE, size, mtimeMs], [`${DATABASE}-wal`, log.size, log.mtimeMs]];
  } catch (e) { return e.code === 'ENOENT' ? [] : null; }
}
export const hasDatabase = (marks) => marks.some(([name]) => name === DATABASE);
// DH-2896: the databases' marks of every home a run list can come from (`named` are the homes the project's run journal
// names), as one text to compare, or null where they prove nothing: a home without a database holds no run, but when none
// holds one the runs are kept somewhere hb does not look.
export function runListMarks(named = [], platform = process.platform) {
  const homes = new Set([...engineHomes().map((h) => h.home), ...named].map((home) => path.resolve(home)));
  const marks = [...homes].map((home) => [home, databaseMarks(home, platform)]);
  return marks.every(([, m]) => m) && marks.some(([, m]) => hasDatabase(m)) ? JSON.stringify(marks) : null;
}
const sameMarks = (saved, marks) => marks !== null && JSON.stringify(saved) === JSON.stringify(marks);
export function runMarks(home, platform = process.platform) {
  const marks = databaseMarks(home, platform);
  if (!marks) return null;
  const names = (dir) => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
  const workspaces = path.join(home, 'workspaces');
  for (const owner of names(workspaces)) {
    for (const repo of names(path.join(workspaces, owner))) {
      for (const leaf of ['artifacts/runs', 'worktrees', 'logs']) {
        const dir = path.join(workspaces, owner, repo, leaf);
        try { marks.push([dir, fs.statSync(dir).mtimeMs]); } catch { /* not created */ }
      }
    }
  }
  return marks;
}
// DH-1522: one entry per home, `{ marks, limit, listing }`, holding the listing read with the largest limit; it answers
// a smaller or equal limit by its newest runs, and a larger one only when it is whole. An entry without a numeric
// limit is the old per-limit format: never used, dropped at the next save.
const readSavedListings = (file) => readJson(file, {});
// DH-1579: a saved file is written only where git ignores it (an older release's ignore file may not), so a save never
// dirties the checkout: null there. An unreadable file or one that holds no object is replaced.
function openSaved(project, name) {
  const file = statePath(project, name);
  if (!git(project, 'check-ignore', '-q', '--', file).ok) return null;
  let all = {};
  try { all = readJson(file, {}); } catch { /* unreadable: replaced */ }
  return { file, all: all && typeof all === 'object' && !Array.isArray(all) ? all : {} };
}
const isWhole = (listing) => !(Number.isInteger(listing.total) && listing.total > listing.runs.length);
// The saved listing that answers this entry now, or null: the selected home, a moved mark, an unfinished saved run, a
// short listing read with a smaller limit, or no or an unreadable saved listing reads live. `all` is the parsed file.
function savedListing(all, entry, limit, marks) {
  if (entry.selected) return null;
  const saved = all?.[entry.home];
  const runs = saved?.listing?.runs;
  // DH-1591: a saved fallback (an earlier release's, or one whose --all proof failed) is read live and proven again. One
  // whose --all answer named runs (provenEmpty) is settled: that home is not empty. engineListings decides whether it may answer.
  if (saved?.listing?.scopeFallback === true && saved.listing.others !== true) return null;
  if (!Number.isInteger(saved?.limit) || !Array.isArray(runs) || !sameMarks(saved.marks, marks)) return null;
  if (saved.limit < limit && !isWhole(saved.listing)) return null;
  return runs.every((r) => FINISHED.has(r?.status)) ? { ...saved.listing, runs: runs.slice(0, limit) } : null;
}
// Saves an unselected home's live answer with the marks read before that read, so a run that starts during the read moves
// a mark past the saved one. A lost race between two writers only costs a later live read. An entry with the same marks
// read with a larger limit, whose runs are all finished, is kept: it still answers this limit.
function saveListing(project, entry, limit, marks, listing) {
  if (entry.selected || !marks || !Array.isArray(listing?.runs)) return;
  try {
    const saved = openSaved(project, SAVED_LISTINGS);
    if (!saved) return;
    const kept = Object.fromEntries(Object.entries(saved.all).filter(([, v]) => Number.isInteger(v?.limit)));
    const prior = kept[entry.home];
    if (prior && prior.limit > limit && savedListing(kept, entry, limit, marks)) return;
    kept[entry.home] = { marks, limit, listing };
    // DH-2812: the file holds the rows of every home, tens of megabytes on a long-lived project, so the same answer is not written again.
    if (JSON.stringify(prior) !== JSON.stringify(kept[entry.home])) writeJsonAtomic(saved.file, kept);
  } catch { /* a state folder that cannot be written only loses the saving */ }
}
// DH-1524: drops the saved listing of the selected home, the one a resume works in. A resumed run appends to files that
// already exist, so the marks of a home without a database file may not move, and its old saved entry would answer once
// the home is unselected again. A missing, unreadable or non-object file, or one without the entry, is left as it is.
export function forgetSavedListing(project) {
  for (const name of [SAVED_LISTINGS, SAVED_WHOLE]) {
    try {
      const file = statePath(project, name);
      const all = readSavedListings(file);
      const home = listingEntries(project)[0].home;
      if (!all || typeof all !== 'object' || Array.isArray(all) || !Object.hasOwn(all, home)) continue;
      delete all[home];
      writeJsonAtomic(file, all);
    } catch { /* a missing or unreadable saved file changes nothing */ }
  }
}
// Each entry with its marks and, when one answers, its saved listing. `fresh` reads every home live. The saved file is
// parsed once per call, and only when an unselected home may be answered from it.
function withSaved(project, entries, limit, fresh, readSaved = readSavedListings) {
  let all = null;
  if (!fresh && entries.some((e) => !e.selected)) {
    try { all = readSaved(statePath(project, SAVED_LISTINGS)); } catch { /* unreadable: every home reads live */ }
  }
  return entries.map((entry) => {
    const marks = entry.selected ? null : runMarks(entry.home);
    return { entry, marks, saved: fresh || entry.selected ? null : savedListing(all, entry, limit, marks) };
  });
}

// Every known engine home's run list, each with the binary that can read it. An uncreated home, or a home this project
// never used, is skipped and adds no rows; the selected engine's home is always asked, even before its first run, and an
// idle unselected home is answered from its saved listing unless `fresh`. `list` (tests) answers for one home.
// `selectedListing`, when given, is the selected home's list a caller has just read with the same arguments.
// `readSaved` (tests) parses the saved listings file. `save: false` writes no saved listing (an observe-only reader).
export function engineListings(project, { limit = 1000, timeout = LIST_MS, release, list, fresh = false, selectedListing, readSaved, save = true } = {}) {
  if (list) return [{ ...listingEntries(project, release)[0], listing: list() }];
  return usedListings(project, withSaved(project, listingEntries(project, release), limit, fresh, readSaved).map(({ entry, marks, saved }) => {
    // A saved fallback spares asking a home this project never used, whose rows are dropped here anyway. One it did use is
    // read live unless its database is among the marks: without it a run resumed there from another checkout moves none.
    if (saved && !(saved.others && !hasDatabase(marks) && engineUsed(project, entry.home, entry.version, saved))) return { ...entry, listing: saved };
    const listing = provenEmpty(project, entry, (entry.selected && selectedListing) || archonTry(entry.bin, project, listArgs(limit), timeout, listEnv(entry)), limit, timeout);
    if (save) saveListing(project, entry, limit, marks, listing);
    return { ...entry, listing };
  }));
}

// DH-1539: every known home's runs that can hold an activation, read live by status, in engineListings' shape. Archon
// counts pending, running and paused besides the finished statuses (it has no queued); the running answer's `counts`
// says which other status needs a call, so a large idle home answers in one short call. `total` is the sum of the three
// counts, so a short answer stays short. An answer without counts is from an Archon that does not filter: the home is
// read whole. A failed call leaves the listing null. Nothing is saved: a holding-only list is not the home's listing.
// An unselected home that answers with no such run adds nothing, so it is left out before usedListings, which asks git,
// reads the run log and hashes the files of a release on that engine.
const HOLDING_STATUSES = ['running', 'pending', 'paused'];
const holdsNone = (e) => !e.selected && e.listing?.runs?.length === 0 && e.listing.total === 0;
export function holdingListings(project, { timeout = LIST_MS, limit = 100000 } = {}) {
  return usedListings(project, listingEntries(project).map((entry) => {
    const read = (args) => archonTry(entry.bin, project, args, timeout, listEnv(entry));
    const byStatus = (status) => read(['workflow', 'runs', '--status', status, '--limit', String(limit), '--json']);
    const first = byStatus('running');
    const counts = first?.counts;
    if (!Array.isArray(first?.runs)) return { ...entry, listing: null };
    if (!HOLDING_STATUSES.every((s) => Number.isInteger(counts?.[s]))) return { ...entry, listing: read(listArgs(limit)) };
    let runs = first.runs;
    for (const status of HOLDING_STATUSES.slice(1)) {
      if (counts[status] === 0) continue;
      const more = byStatus(status);
      if (!Array.isArray(more?.runs)) return { ...entry, listing: null };
      runs = runs.concat(more.runs);
    }
    return { ...entry, listing: { runs, total: HOLDING_STATUSES.reduce((n, s) => n + counts[s], 0), scopeFallback: first.scopeFallback } };
  }).filter((e) => !holdsNone(e)));
}

// DH-1591: an unselected home whose list falls back to another scope has no record of this project. It counts as empty
// only when Archon's explicit all-projects query answers whole, with no rows and no fallback of its own; any other
// answer, a failure included, leaves the fallback listing, which keeps the merged list refusing. `others` marks one whose
// query named runs, so the saved listing may answer while nothing in that home changes.
function provenEmpty(project, entry, listing, limit, timeout) {
  if (entry.selected || listing?.scopeFallback !== true) return listing;
  const all = archonTry(entry.bin, project, ['workflow', 'runs', '--all', '--limit', String(limit), '--json'], timeout, listEnv(entry));
  if (!Array.isArray(all?.runs) || all.scopeFallback === true) return listing;
  if (all.runs.length > 0) return { ...listing, others: true };
  return all.total === 0 ? { runs: [], total: 0 } : listing;
}

// The listings of the homes as one, each row tagged with `_home`. null when a required home could not be read or a list
// was short, so a caller that needs the whole inventory does not act on part of it.
export function mergeListings(listings) {
  let total = 0;
  const runs = [];
  for (const entry of listings) {
    const listing = entry.listing;
    // An older home hb could not decide about: its reason goes with the list, and so do the runs known up to there, whose
    // total stays short of them, for a view that shows part of a list.
    if (entry.refused) return { ...(entry.known && { runs: runs.concat(entry.known.map((r) => ({ ...r, _home: entry.home }))) }), total, scopeFallback: true, refused: entry.refused };
    if (!Array.isArray(listing?.runs)) return null;
    if (listing.scopeFallback) return { runs: runs.concat(listing.runs.map((r) => ({ ...r, _home: entry.home }))), total, scopeFallback: true };
    // A listing that answers without a total is the whole list it returned; a total that is smaller than its rows is short.
    const seen = Number.isInteger(listing.total) ? listing.total : listing.runs.length;
    if (seen < listing.runs.length) return null;
    total += seen;
    runs.push(...listing.runs.map((r) => ({ ...r, _home: entry.home })));
  }
  return { runs, total };
}

// --- this project's runs in the older homes (DH-2584) ---

const LIST_CAP = 100000;
// A list read with a larger limit until it is whole: { listing }, or { problem } for a failed or short read. `listing`
// is the answer already read with `limit`. Without a total only an answer shorter than its limit is whole: a full one may
// have been cut off.
function untilWhole(listing, limit, read) {
  for (;;) {
    if (!Array.isArray(listing?.runs)) return { problem: 'could not list its runs' };
    const count = listing.runs.length;
    const total = Number.isInteger(listing.total) ? listing.total : null;
    if (total === null ? count < limit : total === count) return { listing };
    if (count < limit || limit >= LIST_CAP) return { problem: `listed ${count} of ${total ?? 'an unknown number of'} runs` };
    limit = Math.min(limit * 10, LIST_CAP);
    listing = read(limit);
  }
}

// Everything an older home holds that placing its runs needs: { runs, scoped, projects } as ownRuns takes them, or
// { problem, runs } with the runs seen so far. `first` is the home's answer for this project alone, read with `limit`.
// The registrations are asked for only when there are runs.
function readWhole(project, entry, first, limit, timeout) {
  const read = (args) => archonTry(entry.bin, project, args, timeout, listEnv(entry));
  const recognised = first?.scopeFallback !== true;
  const own = recognised ? untilWhole(first, limit, (n) => read(listArgs(n))) : { listing: { runs: [] } };
  if (own.problem) return { ...own, runs: first?.runs };
  const allArgs = (n) => ['workflow', 'runs', '--all', '--limit', String(n), '--json'];
  const size = Math.max(limit, 1000);
  const all = untilWhole(read(allArgs(size)), size, (n) => read(allArgs(n)));
  if (all.problem || all.listing.scopeFallback) return { problem: all.problem ?? 'could not list the runs of all its projects', runs: first.runs };
  const runs = [...new Map([...all.listing.runs, ...own.listing.runs].map((r) => [r.id, listedRow(r)])).values()];
  const scoped = recognised ? own.listing.runs.map((r) => r.id) : null;
  if (!runs.length) return { runs, scoped, projects: [] };
  const projects = read(['project', 'list', '--json'])?.projects;
  if (!Array.isArray(projects)) return { problem: 'could not list its projects', runs };
  return { runs, scoped, projects: projects.map((p) => ({ id: p.id, folder: p.default_cwd ?? p.path })) };
}

// The homes a merged list reads, each older one with its marks and, by the rules of a saved listing (withSaved), what
// readWhole last read there. Folders are saved, never where they lead: that is looked up at every read.
export function withSavedWhole(project, named, release) {
  let all = null;
  try { all = readSavedListings(statePath(project, SAVED_WHOLE)); } catch { /* unreadable: every home reads live */ }
  return listingEntries(project, release, named).map((entry) => {
    if (entry.selected) return { entry };
    const marks = runMarks(entry.home);
    const saved = all?.[entry.home];
    const answers = Array.isArray(saved?.runs) && Array.isArray(saved.projects) && sameMarks(saved.marks, marks)
      && saved.runs.every((r) => FINISHED.has(r?.status));
    return { entry, marks, saved: answers ? saved : null };
  });
}

// An older home as a merged list counts it: its listing holds our runs alone, or `refused` says which home hb could not
// decide about, why and what to do. null for a home this project never used. A registration of this project is proof of
// use beside those of engineUsed. The engine in use comes here too for a caller that asks for it (mergedEntry); its home
// counts whether or not this project used it, and a first run there names the project's own runs.
function ownEntry(project, entry, whole, limit) {
  const refuse = (why, known) => ({ ...entry, listing: null, refused: `${entry.selected ? '' : 'older '}Archon home ${entry.home} ${why}`, known });
  const used = () => entry.selected || entry.named || engineUsed(project, entry.home, entry.version, { runs: whole.runs });
  if (whole.problem) return used() ? refuse(`${whole.problem}; try again`) : null;
  const { runs, registered, unplaced } = ownRuns({ ...whole, own: repositoryOf(path.resolve(project)), recorded: recordedRuns(project) });
  if (!registered && !runs.length && !used()) return null;
  if (!unplaced) return { ...entry, listing: { runs: runs.slice(0, limit), total: runs.length } };
  const stuck = `holds the unfinished run ${unplaced.id} (${unplaced.status}), and no project registered there tells whose it is: `;
  if (entry.selected) {
    return refuse(`${stuck}have a person check that run first; when it is not this project's, a first run here helps, `
      + 'and the self-test uses no AI model: hb run hornbook-selftest --as <you>', [...runs, unplaced]);
  }
  return refuse(`${stuck}have a person check it and, if nobody needs it, look in its worktree for uncommitted files and files Git ignores first, because hb looked into no folder; then end it with: ${releaseCommand(entry.bin, unplaced.id, listEnv(entry))} (${ABANDON_EFFECT})`, [...runs, unplaced]);
}

// The one entry of a merged list: the selected home's answer as it came, an older home's by ownEntry, saving what was
// read. `placeSelected` places the selected home's runs too while its engine does not know the project (DH-2750); its
// list is read live every time.
function mergedEntry(project, { entry, marks, saved }, answer, limit, timeout, save, placeSelected = false) {
  if (entry.selected && !(placeSelected && answer?.scopeFallback === true)) return { ...entry, listing: answer };
  const whole = saved ?? readWhole(project, entry, answer, limit, timeout);
  if (save && marks && !saved && !whole.problem) {
    try {
      const opened = openSaved(project, SAVED_WHOLE);
      if (opened) writeJsonAtomic(opened.file, { ...opened.all, [entry.home]: { marks, ...whole } });
    } catch { /* a state folder that cannot be written only loses the saving */ }
  }
  return ownEntry(project, entry, whole, limit);
}

// Every home's listing for a merged list: engineListings' shape, with the older homes' runs placed by their registration.
export function mergedListings(project, { limit = 1000, timeout = LIST_MS, save = true, placeSelected } = {}) {
  return withSavedWhole(project).map((home) => mergedEntry(project, home,
    home.saved ? null : archonTry(home.entry.bin, project, listArgs(limit), timeout, listEnv(home.entry)), limit, timeout, save, placeSelected)).filter(Boolean);
}

// Both known homes' complete run list as one (mergeListings).
export function allRunsListing(project, { limit = 1000, save, placeSelected } = {}) {
  return mergeListings(mergedListings(project, { limit, save, placeSelected }));
}

// allRunsListing, read by children that start now, so the read goes on beside other work (DH-1386). Each home's list
// runs in its own hb child (src/runs-list-child.mjs) that writes its answer to a file, so nothing waits on a pipe while
// this process is blocked in a synchronous call. `wait()` awaits the children; `take()` waits for their files without
// the event loop, for a synchronous caller. Both then apply the checks allRunsListing applies, and answer or throw as it
// does; a failure to start is thrown by both.
export function startRunsListing(project, { limit = 1000, timeout = LIST_MS, homes = [], separate = false } = {}) {
  let entries, dir, children;
  try {
    entries = withSavedWhole(project, homes);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-runs-'));
    // A home answered from its saved listing starts no child.
    children = entries.map(({ entry, saved }, i) => {
      if (saved) return null;
      const out = path.join(dir, `${i}.json`);
      const env = listEnv(entry);
      const child = spawn(process.execPath, [path.join(builderRoot, 'src/runs-list-child.mjs'), JSON.stringify([entry.bin, listArgs(limit), timeout, out])], { cwd: project, env, ...startEnv(env), stdio: 'ignore', windowsHide: true });
      return { out, closed: new Promise((resolve) => { child.on('close', resolve); child.on('error', resolve); }) };
    });
  } catch (error) {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    const fail = () => { throw error; };
    return { take: fail, wait: async () => fail() };
  }
  let result = null;
  const finish = () => {
    if (!result) {
      try {
        // The child's answer read as archonTry reads one; a child that wrote none gives no answer.
        const answer = (file) => { try { const r = JSON.parse(fs.readFileSync(file, 'utf8')); return tryAnswer(r, listArgs(limit)); } catch { return null; } };
        const listings = entries.map((home, i) => mergedEntry(project, home, home.saved ? null : answer(children[i].out), limit, timeout, true)).filter(Boolean);
        result = { value: separate ? listings : mergeListings(listings) };
      } catch (error) { result = { error }; }
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (result.error) throw result.error;
    return result.value;
  };
  return {
    async wait() { await Promise.all(children.filter(Boolean).map((c) => c.closed)); return finish(); },
    take() {
      if (result) return finish();
      // shortcut: a child that dies without writing is waited for until the bound; a crash of node itself is that rare.
      const end = Date.now() + timeout + 15000;
      const pause = new Int32Array(new SharedArrayBuffer(4));
      for (const { out } of children.filter(Boolean)) while (!exists(out) && Date.now() < end) Atomics.wait(pause, 0, 0, 20);
      return finish();
    },
  };
}

// The same for a caller that hands an Archon-style argv (`workflow runs --limit <n>`).
export function allRunsJson(project, args = [], { placeSelected } = {}) {
  const at = args.indexOf('--limit');
  return allRunsListing(project, { limit: at >= 0 ? Number(args[at + 1]) : 1000, placeSelected });
}

// A reader for a caller that passes through to Archon, like hb deliver's injected `runs`: a run list covers both known
// homes, before this project's first run too, one run's detail comes from the home that owns it, and every other call
// keeps the ordinary archonJson behavior.
export function runsReader(project, args = [], timeout) {
  if (args[0] === 'workflow' && args[1] === 'runs') return allRunsJson(project, args, { placeSelected: true });
  if (args[0] === 'workflow' && args[1] === 'get' && typeof args[2] === 'string') return withRunHome(project, args[2], () => archonJson(project, args, timeout));
  return archonJson(project, args, timeout);
}

// Runs fn under the home that owns this run, or unbound when no home has it (the selected route then answers, as before).
export function withRunHome(project, runId, fn) {
  const found = runHomeFor(project, runId);
  return found ? withArchonHome(found, fn) : fn();
}

// One run's detail, read through the home that owns it. Without a known home the selected route answers.
export function runDetailAt(project, runId, home) {
  if (!home) return archonJson(project, ['workflow', 'get', runId, '--verbose']);
  const version = engineHomes().find((h) => h.home === home)?.version;
  return withArchonHome({ home, bin: engineBinFor(project, version) }, () => archonJson(project, ['workflow', 'get', runId, '--verbose']));
}
