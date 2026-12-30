// hb clean --records --older-than <days> [--yes] (DH-1651): packs each old run of a DONE or CLOSED task into one
// <state>/records-archive/<run-id>.tar.gz with an index line, and only then removes the originals: the run's Archon
// artifacts folder, its Archon log and its launch log. Without --yes it lists and writes nothing. runs.jsonl,
// archon.db and the workflow sources stay.
import fs from 'node:fs';
import path from 'node:path';
import { engineHomes } from './archon-home.mjs';
import { isOperatorStop, operatorStops } from './run-stops.mjs';
import { journalLines } from './verdict-recording.mjs';
import { archonRuns, fetchedStages } from './clean.mjs';
import { currentVerdicts } from './evidence.mjs';
import { statePath } from './names.mjs';
import { sizeText, workspaceFolders } from './run-records.mjs';
import { run, sha256 } from './util.mjs';

const DAY = 24 * 60 * 60 * 1000;
const VERDICTS = ['passed', 'blocked', 'interrupted'];
const GOING = ['running', 'pending', 'queued', 'paused'];
const FINISHED = ['DONE', 'CLOSED'];
const LAUNCH_LOG = /^last-run-.*\.log$/;
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

const lstat = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
// Every non-folder entry under dir, as paths relative to base with forward slashes.
function filesUnder(dir, base) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(p, base) : [path.relative(base, p).split(path.sep).join('/')];
  });
}

// The parts of one run that exist, each { cwd, name, files }: name is stored relative to cwd, files are the archive
// entries it gives.
function partsOf(id, log, folders) {
  const parts = [];
  for (const dir of folders) {
    const artifacts = path.join('artifacts', 'runs', id);
    if (lstat(path.join(dir, artifacts))?.isDirectory()) parts.push({ cwd: dir, name: artifacts, files: filesUnder(path.join(dir, artifacts), dir) });
    const archonLog = path.join('logs', `${id}.jsonl`);
    if (lstat(path.join(dir, archonLog))?.isFile()) parts.push({ cwd: dir, name: archonLog, files: [archonLog.split(path.sep).join('/')] });
  }
  // Only a launch log by its own name; runs.jsonl names it by absolute path.
  if (typeof log === 'string' && LAUNCH_LOG.test(path.basename(log)) && lstat(log)?.isFile()) parts.push({ cwd: path.dirname(log), name: path.basename(log), files: [path.basename(log)] });
  return parts;
}
const bytesOf = (parts) => parts.reduce((n, p) => n + p.files.reduce((m, f) => m + fs.lstatSync(path.join(p.cwd, f)).size, 0), 0);

/** The runs hb clean --records would archive: { runs: [{ run, task, workflow, verdict, at, days, bytes }], bytes }.
 * Reads Archon's run list and the fetched backlog first; either one unreadable throws before anything is written.
 * listings, stages, homes and now are injectable for tests. */
export function recordsPlan(project, { olderThan, now = () => new Date(), listings, stages = () => fetchedStages(project), homes = engineHomes() } = {}) {
  if (!Number.isInteger(olderThan) || olderThan < 1) throw new Error('--older-than takes a positive whole number of days');
  const archon = new Map(archonRuns(project, listings).map((r) => [r.id, r]));
  const taskStages = stages();
  const lines = journalLines(project);
  const held = new Set([...operatorStops(project).values()].filter((row) => !row.operatorStopResolution).map((row) => row.run));
  // A run's task, workflow and launch log come from its rows that are not verdict rows.
  const launches = new Map();
  for (const row of lines) {
    if (typeof row.run !== 'string' || !row.run || row.verdict) continue;
    const l = launches.get(row.run) ?? {};
    l.task ??= row.task ?? row.deliveryLaunch?.task;
    l.workflow ??= row.workflow;
    l.log ??= row.log;
    launches.set(row.run, l);
  }
  const folders = workspaceFolders(project, homes);
  const cut = now().getTime() - olderThan * DAY;
  const runs = [];
  for (const [id, { line }] of currentVerdicts(lines)) {
    const at = Date.parse(line.at);
    const l = launches.get(id) ?? {};
    const a = archon.get(id);
    if (!VERDICTS.includes(line.verdict) || !(at <= cut) || !l.task || !FINISHED.includes(taskStages.get(l.task))) continue;
    if (held.has(id) || (a && (GOING.includes(a.status) || isOperatorStop(a)))) continue;
    const parts = partsOf(id, l.log, folders);
    if (!parts.length) continue;
    runs.push({ run: id, task: l.task, workflow: line.workflow ?? l.workflow ?? null, verdict: line.verdict, at: line.at, days: Math.floor((now().getTime() - at) / DAY), bytes: bytesOf(parts), parts });
  }
  return { runs, bytes: runs.reduce((n, r) => n + r.bytes, 0) };
}

// Writes the archive with the system tar, each part stored relative to its own folder.
export function tarArchive(file, parts) {
  run(TAR, ['-czf', file, ...parts.flatMap((p) => ['-C', p.cwd, p.name])]);
}

// Archives one run: write, list back, hash, index, then remove the originals. Throws with the originals in place when
// any step before the removal fails.
function archiveOne(dir, r, archiver) {
  const file = path.join(dir, `${r.run}.tar.gz`);
  // An earlier archive may hold files already removed: it is never overwritten or removed, so the run is left to a person.
  if (lstat(file)) throw new Error(`${file} already exists, from an earlier archive of this run; its remaining files stay`);
  try {
    archiver(file, r.parts);
    const listed = new Set(run(TAR, ['-tzf', file]).stdout.split(/\r?\n/).map((n) => n.replace(/^\.\//, '')));
    const lost = r.parts.flatMap((p) => p.files).filter((f) => !listed.has(f));
    if (lost.length) throw new Error(`the archive does not list ${lost.length} of its files, first ${lost[0]}`);
  } catch (e) {
    fs.rmSync(file, { force: true });
    throw e;
  }
  const data = fs.readFileSync(file);
  fs.appendFileSync(path.join(dir, 'index.jsonl'), `${JSON.stringify({ run: r.run, task: r.task, workflow: r.workflow, verdict: r.verdict, at: r.at, archive: file, sha256: sha256(data), bytes: data.length })}\n`);
  try { for (const p of r.parts) fs.rmSync(path.join(p.cwd, p.name), { recursive: true }); }
  catch (e) { throw new Error(`archived to ${file}, but removing its originals failed: ${e.message}`); }
  return file;
}

/** --yes: archives every run of recordsPlan; { runs, bytes, archived: [{ run, archive }], failed: [{ run, error }] }. */
export function archiveRecords(project, { archiver = tarArchive, ...opts } = {}) {
  const plan = recordsPlan(project, opts);
  const dir = statePath(project, 'records-archive');
  const archived = [], failed = [];
  for (const r of plan.runs) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      archived.push({ run: r.run, archive: archiveOne(dir, r, archiver) });
    } catch (e) {
      failed.push({ run: r.run, error: e.message });
    }
  }
  return { ...plan, archived, failed };
}

// Plain-text listing; parts are internal and left out of --json by the caller through publicRuns.
export const publicRuns = (r) => ({ ...r, runs: r.runs.map(({ parts, ...rest }) => rest) });
export function formatRecords(r) {
  const lines = r.runs.map((x) => `${x.run}  ${x.task}  ${x.workflow ?? '-'}  ${x.verdict}  ${x.days} days  ${sizeText(x.bytes)}`);
  lines.push(`total: ${r.runs.length} run${r.runs.length === 1 ? '' : 's'}, ${sizeText(r.bytes)}`);
  if (r.archived) lines.push(...r.archived.map((a) => `archived ${a.run} -> ${a.archive}`), ...r.failed.map((f) => `failed ${f.run}: ${f.error}`));
  else if (r.runs.length) lines.push('the same command with --yes archives them');
  return lines.join('\n');
}
