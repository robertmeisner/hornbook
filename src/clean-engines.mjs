// hb clean's engine report (DH-2321). Every Archon engine version this machine ran keeps its home under
// <base>/hornbook-engines/<version> and its program under <hb home>/tools/archon/<version>, and nothing removes them. The
// report names each home and program no listed project's active release pins, with its size and run count, and says
// why one is still in use. It removes nothing: deleting a home deletes that engine's run records, a person's decision.
import fs from 'node:fs';
import path from 'node:path';
import { engineHomes, isLegacyEngine } from './archon-home.mjs';
import { activeRelease } from './archon.mjs';
import { projectsList } from './changes.mjs';
import { storeDir } from './util.mjs';

const OPEN = ['pending', 'queued', 'running', 'paused'];
const mb = (bytes) => (bytes / 2 ** 20).toFixed(1);
// Bytes from lstat alone, as bytesOf counts them; an old home may hold a run in flight, so an entry that vanishes
// while it is walked counts as nothing instead of stopping hb clean.
function bytesOf(p) {
  try {
    const st = fs.lstatSync(p);
    return st.isDirectory() ? fs.readdirSync(p).reduce((n, name) => n + bytesOf(path.join(p, name)), st.size) : st.size;
  } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return 0; throw e; }
}
const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const folders = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return []; throw e; }
};

// The engine versions the active releases pin, of this project and every project hb lists, and the projects whose
// active release cannot be read: { pinned: Set, unreadable: [{ project, reason }] }.
function pins(project) {
  const pinned = new Set();
  const unreadable = [];
  const seen = new Set();
  // Only the paths are read; me: {} skips hashing this hb's own code, which the release state column needs.
  for (const p of [project, ...projectsList({ me: {} }).map((e) => e.path)]) {
    if (seen.has(key(p))) continue;
    seen.add(key(p));
    try {
      const archon = activeRelease(p).tools?.archon;
      if (archon && typeof archon.version !== 'string') throw new Error('its Archon pin names no version');
      if (archon) pinned.add(archon.version);
    } catch (e) { unreadable.push({ project: p, reason: e.message }); }
  }
  return { pinned, unreadable };
}

// Why a home is still in use, or null: listed is its engineListings entry (missing when hb did not read it).
function homeUse(home, version, listed, hasProgram, { verdicts, foreign }) {
  if (!listed) {
    return hasProgram ? 'hb did not read its run list (no run of this project is recorded there), so it cannot tell what the home holds'
      : `it has no engine program (Archon ${version}) here, so hb cannot list its runs`;
  }
  const runs = listed.listing.runs;
  const open = runs.find((r) => OPEN.includes(r?.status));
  if (open) return `Archon lists run ${open.id} as ${open.status}`;
  const unchecked = runs.find((r) => !foreign(r) && !verdicts.has(r?.id));
  if (unchecked) return `hb has not recorded a verdict for run ${unchecked.id}`;
  return null;
}

/** The engine report: { unreadable: [{ project, reason }], homes: [{ home, version, bytes, runs, program, use }],
 * programs: [{ path, version, home, bytes, use }] }. A home or program is unused when its use is null; program is
 * { path, bytes } or null, runs null when hb did not read the home's run list. state is what hb clean read:
 * { listings: engineListings' entries, verdicts: Map run id -> verdict, foreign(row): another repository's run }. */
export function engineReport(project, state, { homes = engineHomes(), tools = path.join(storeDir(), 'tools', 'archon') } = {}) {
  const { pinned, unreadable } = pins(project);
  const blocked = unreadable.length ? `hb cannot read the active release of ${unreadable.map((u) => u.project).join(', ')}, so it cannot tell which engines are in use` : null;
  const programs = new Map(folders(tools).map((v) => [v, path.join(tools, v)]));
  const listedAt = (home) => state.listings.find((e) => key(e.home) === key(home) && Array.isArray(e.listing?.runs));
  const out = { unreadable, homes: [], programs: [] };
  for (const { home, version } of homes) {
    const listed = listedAt(home);
    if (isLegacyEngine(version)) {
      // The legacy base is the whole Archon home, never reported itself; its program stays while the base holds runs.
      const dir = programs.get(version);
      if (!dir || pinned.has(version)) continue;
      const runs = listed?.listing.runs.length;
      const use = runs === undefined ? `hb did not read the run list of the legacy Archon home ${home}, which this program reads`
        : runs ? `the legacy Archon home ${home} holds ${runs} runs this program reads` : blocked;
      out.programs.push({ path: dir, version, home, bytes: bytesOf(dir), use });
      continue;
    }
    if (pinned.has(version)) continue;
    const dir = programs.get(version);
    out.homes.push({
      home, version, bytes: bytesOf(home), runs: listed ? listed.listing.runs.length : null,
      program: dir ? { path: dir, bytes: bytesOf(dir) } : null,
      use: homeUse(home, version, listed, !!dir, state) ?? blocked,
    });
  }
  const known = new Set(homes.map((h) => h.version));
  for (const [version, dir] of programs) {
    if (known.has(version) || pinned.has(version)) continue;
    out.programs.push({ path: dir, version, home: null, bytes: bytesOf(dir), use: blocked });
  }
  return out;
}

/** The report's lines for hb clean's listing; none when it names nothing. */
export function engineLines({ unreadable, homes, programs }) {
  if (!unreadable.length && !homes.length && !programs.length) return [];
  const state = (use) => (use ? `in use: ${use}` : 'no project uses it');
  const unused = (items) => items.filter((i) => !i.use);
  const lines = [
    ...unreadable.map((u) => `engines: cannot read the active release of project ${u.project} (${u.reason}), so no engine is reported unused`),
    ...homes.map((h) => `engine home ${h.home} (Archon ${h.version}): ${state(h.use)}; ${mb(h.bytes)} MB, ${h.runs ?? 'unknown'} runs; ${h.program ? `its program ${h.program.path} ${mb(h.program.bytes)} MB` : 'no program'}`),
    ...programs.map((p) => `engine program ${p.path} (Archon ${p.version}): ${state(p.use)}; ${mb(p.bytes)} MB`),
  ];
  const homeBytes = unused(homes).reduce((n, h) => n + h.bytes + (h.program?.bytes ?? 0), 0);
  const programBytes = unused(programs).reduce((n, p) => n + p.bytes, 0);
  lines.push(`engines: ${unused(homes).length} unused engine homes with their programs (${mb(homeBytes)} MB), ${unused(programs).length} unused engine programs (${mb(programBytes)} MB); hb clean removes none of them: deleting an engine home deletes its run records, so that is a person's decision`);
  return lines;
}
