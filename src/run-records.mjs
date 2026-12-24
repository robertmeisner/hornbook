// The disk the project's run records use (DH-1650), for hb doctor: Archon's run artifacts and logs in every workspace
// folder of the project, the folders beside the run folders (DH-2910), the state folder's runs.jsonl and launch logs, and
// each engine home's archon.db, which every project of that home shares. Reads file sizes and runs.jsonl only: it never opens archon.db and never writes.
// A part that cannot be read is 'unknown'.
import fs from 'node:fs';
import path from 'node:path';
import { engineHomes } from './archon-home.mjs';
import { primaryOf } from './changes.mjs';
import { statePath } from './names.mjs';
import { git } from './util.mjs';

export const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
export const real = (p) => { try { return key(fs.realpathSync(p)); } catch { return key(p); } };

// The workspaces/<owner>/<repo> folders of every known Archon engine home whose source link resolves to this project's
// folder (DH-1152): the legacy base and each versioned engine home that exists.
export function workspaceFolders(project, homes = engineHomes()) {
  const here = real(project);
  return allWorkspaces(homes).filter((dir) => real(path.join(dir, 'source')) === here);
}
const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)).sort(); } catch { return []; } };
const allWorkspaces = (homes) => homes.flatMap(({ home }) => subdirs(path.join(home, 'workspaces')).flatMap(subdirs));

// The project's folder in the main checkout and in every linked worktree; the main one alone when Git does not answer.
function checkouts(main) {
  const listed = [...git(main, 'worktree', 'list', '--porcelain').stdout.matchAll(/^worktree (.+?)\r?$/gm)].map((m) => real(m[1]));
  const below = listed.length ? path.relative(listed[0], real(main)) : '';
  return new Set([real(main), ...listed.map((dir) => real(path.join(dir, below)))]);
}

// For the report only, which removes nothing: the folders whose source link leads to a checkout of this project, and those
// whose link leads nowhere but that hold a run its journal names (DH-2910). Throws when only such folders exist and the
// journal cannot say whose they are.
function reportFolders(main, homes, journal) {
  const all = allWorkspaces(homes);
  const own = checkouts(main);
  const linked = all.filter((dir) => own.has(real(path.join(dir, 'source'))));
  const unlinked = all.filter((dir) => !fs.existsSync(path.join(dir, 'source')));
  if (journal === 'unknown') {
    if (unlinked.length && !linked.length) throw new Error('the run journal cannot be read');
    return linked;
  }
  const ids = new Set(journal.split('\n').map((line) => { try { return JSON.parse(line)?.run; } catch { return undefined; } }));
  return [...linked, ...unlinked.filter((dir) => subdirs(path.join(dir, 'artifacts', 'runs')).some((run) => ids.has(path.basename(run))))];
}

export const sizeText = (bytes) => (bytes < 2 ** 20 ? `${Math.round(bytes / 1024)} KB` : bytes < 2 ** 30 ? `${(bytes / 2 ** 20).toFixed(1)} MB` : `${(bytes / 2 ** 30).toFixed(1)} GB`);

const DAY = 24 * 60 * 60 * 1000;
const LAUNCH_LOG = /^last-run-.*\.log$/;
const missing = (e) => e.code === 'ENOENT';
// An entry that vanishes while it is read counts as nothing.
const sizeOf = (p) => { try { return fs.lstatSync(p).size; } catch (e) { if (missing(e)) return 0; throw e; } };
function bytesUnder(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? bytesUnder(path.join(dir, e.name)) : sizeOf(path.join(dir, e.name));
  return n;
}
// The entries of dir that pick keeps, as { bytes, count }; a folder that does not exist holds none.
function entries(dir, pick, size) {
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { if (missing(e)) return { bytes: 0, count: 0 }; throw e; }
  const kept = list.filter(pick);
  return { bytes: kept.reduce((n, e) => n + size(path.join(dir, e.name)), 0), count: kept.length };
}
const sum = (parts) => parts.reduce((a, b) => ({ bytes: a.bytes + b.bytes, count: a.count + b.count }), { bytes: 0, count: 0 });
const unknown = (fn) => { try { return fn(); } catch { return 'unknown'; } };

// The oldest run's age in whole days, from the earliest `at` in runs.jsonl; null when no line has one.
function oldestDays(text, now) {
  const times = text.split('\n').map((line) => { try { return Date.parse(JSON.parse(line)?.at); } catch { return NaN; } }).filter(Number.isFinite);
  return times.length ? Math.floor((now().getTime() - Math.min(...times)) / DAY) : null;
}

export function runRecords(project, { env = process.env, homes = engineHomes(env), now = () => new Date() } = {}) {
  // A linked worktree has no records of its own: they are the main checkout's.
  const main = primaryOf(project) ?? project;
  const state = statePath(main);
  const runsText = unknown(() => fs.readFileSync(path.join(state, 'runs.jsonl'), 'utf8'));
  const folders = unknown(() => reportFolders(main, homes, runsText));
  const inFolders = (fn) => (folders === 'unknown' ? 'unknown' : unknown(() => fn(folders)));
  return {
    runs: inFolders((dirs) => sum(dirs.map((dir) => entries(path.join(dir, 'artifacts', 'runs'), (e) => e.isDirectory(), bytesUnder)))),
    // Each folder beside the run folders, with its size: hb names it and does not say what it is.
    beside: inFolders((dirs) => dirs.flatMap((dir) => {
      const artifacts = path.join(dir, 'artifacts');
      let list;
      try { list = fs.readdirSync(artifacts, { withFileTypes: true }); } catch (e) { if (missing(e)) return []; throw e; }
      return list.filter((e) => e.isDirectory() && e.name !== 'runs').map((e) => path.join(artifacts, e.name)).sort().map((folder) => ({ folder, bytes: unknown(() => bytesUnder(folder)) }));
    })),
    logs: inFolders((dirs) => sum(dirs.map((dir) => entries(path.join(dir, 'logs'), (e) => e.isFile() && e.name.endsWith('.jsonl'), sizeOf)))),
    runsJsonl: runsText === 'unknown' ? 'unknown' : { bytes: Buffer.byteLength(runsText) },
    launchLogs: unknown(() => entries(state, (e) => e.isFile() && LAUNCH_LOG.test(e.name), sizeOf)),
    oldestDays: runsText === 'unknown' ? 'unknown' : oldestDays(runsText, now),
    // Each home's database with its -wal and -shm files; a home with no archon.db is not listed.
    databases: homes.flatMap(({ home }) => {
      const db = path.join(home, 'archon.db');
      try { fs.lstatSync(db); } catch (e) { return missing(e) ? [] : [{ home, bytes: 'unknown' }]; }
      return [{ home, bytes: unknown(() => ['', '-wal', '-shm'].reduce((n, s) => n + sizeOf(db + s), 0)) }];
    }),
  };
}

const part = (x, noun) => (x === 'unknown' ? 'unknown' : `${x.count} ${noun}${x.count === 1 ? '' : 's'} ${sizeText(x.bytes)}`);
const size = (bytes) => (bytes === 'unknown' ? 'unknown' : sizeText(bytes));
// The lines hb doctor prints: one run records line, one line per folder beside the run folders, then one line per engine
// home that holds a database.
export function recordLines(r) {
  if (r.unavailable) return [`run records unavailable: ${r.unavailable}`];
  const oldest = r.oldestDays === 'unknown' ? 'unknown' : r.oldestDays === null ? 'none' : `${r.oldestDays} day${r.oldestDays === 1 ? '' : 's'} old`;
  return [
    `run records: archon runs ${part(r.runs, 'folder')}; archon logs ${part(r.logs, 'file')}; runs.jsonl ${size(r.runsJsonl === 'unknown' ? 'unknown' : r.runsJsonl.bytes)}; launch logs ${part(r.launchLogs, 'file')}; oldest run ${oldest}`,
    ...(r.beside === 'unknown' ? ['beside artifacts/runs: unknown'] : (r.beside ?? []).map((b) => `beside artifacts/runs: ${b.folder} ${size(b.bytes)}`)),
    ...(r.databases ?? []).map((d) => `archon.db ${d.home} ${size(d.bytes)}, shared by every project of this home`),
  ];
}
