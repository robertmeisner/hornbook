import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { applySetup, setupLines } from './apply.mjs';
import { observeUi, uiLine } from './archon.mjs';
import { buildRelease, builderIdentity, lockProject } from './build.mjs';
import { checkSourcePayload, ownCheckout, refuseShared, releaseFailure, restoreReleaseFiles, saveReleaseFiles, sourceAgrees } from './source-release.mjs';
import { releaseOrder } from './changes.mjs';
import { readProjectManifest } from './manifest.mjs';
import { statePath } from './names.mjs';
import { install, readActive, releasePath } from './project.mjs';
import { exists, git, readJson } from './util.mjs';
import { validateRelease } from './validate.mjs';
import { BRANCH, readLedger } from '../components/backlog/lib/ledger.mjs';

async function checkLedger(project, active, candidate) {
  const listed = git(project, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes/origin');
  if (!listed.ok && /not a git repository/.test(listed.stderr)) return;
  if (!listed.ok) throw new Error(`cannot read backlog refs: ${listed.stderr.trim()}`);
  const refs = new Map(listed.stdout.trim().split('\n').filter(Boolean).map((line) => { const [sha, ref] = line.split(' '); return [ref, sha]; }));
  const commit = refs.get(`refs/remotes/origin/${BRANCH}`) ?? refs.get(`refs/heads/${BRANCH}`);
  if (!commit) return;
  if (!active.release) throw new Error('existing backlog has no active reader; restore the previous release before upgrading');
  const load = async (dir, label) => {
    try {
      for (const file of ['bin/lib/state.mjs', 'bin/lib/ledger.mjs']) if (!exists(path.join(dir, file))) throw new Error(`missing ${file}`);
      const state = await import(pathToFileURL(path.join(dir, 'bin/lib/state.mjs')).href);
      const ledger = await import(pathToFileURL(path.join(dir, 'bin/lib/ledger.mjs')).href);
      if (typeof state.buildModel !== 'function' || typeof state.deriveTask !== 'function' || typeof ledger.readLedger !== 'function') throw new Error('incompatible reader API');
      return { state, ledger, label };
    } catch (e) { throw new Error(`${label} backlog reader unavailable or incompatible: ${e.message}`); }
  };
  const old = await load(releasePath(project, active.release), 'active');
  const next = await load(candidate, 'candidate');
  const snap = readLedger(project, commit, null);
  const files = new Map(snap.files.map(([p, , content]) => [p, content]));
  const order = new Map(snap.order.map(([p, index, sha]) => [p, { index, commit: sha }]));
  const expected = [...files.keys()].filter((p) => /^tasks\/[^/]+\.md$/.test(p));
  const stages = (reader) => {
    try {
      const model = reader.state.buildModel(new Map(files), new Map(order));
      if (!(model.tasks instanceof Map) || !Array.isArray(model.errors)) throw new Error('incompatible model');
      if (model.errors.length) throw new Error(model.errors.join('; '));
      const parsed = [...model.tasks.values()].map((t) => t.file);
      if (parsed.length !== expected.length || expected.some((f) => !parsed.includes(f))) throw new Error('missing or duplicate task files');
      model.refs = new Map(refs);
      model.commit = commit;
      model.ask = reader.state.asker(project);
      // A reader that exports a point reader reads old commits through its own; an older one gets whole snapshots.
      if (typeof reader.ledger.pointReader === 'function') model.point = reader.ledger.pointReader(project);
      else model.history = (at) => reader.ledger.readLedger(project, at, null);
      const memo = new Map();
      return new Map([...model.tasks.keys()].map((id) => {
        const stage = reader.state.deriveTask(model, id, { repo: project, memo }).stage;
        if (typeof stage !== 'string') throw new Error(`${id}: missing stage`);
        return [id, stage];
      }));
    } catch (e) { throw new Error(`${reader.label} backlog reader: ${e.message}`); }
  };
  const a = stages(old), b = stages(next);
  for (const id of new Set([...a.keys(), ...b.keys()])) if (!a.has(id) || !b.has(id) || a.get(id) !== b.get(id)) throw new Error(`backlog task ${id}: active stage ${a.get(id) ?? 'missing'}, candidate stage ${b.get(id) ?? 'missing'}`);
}

// One step from "is there anything newer?" to an activated, validated release. Nothing is activated
// unless validation passes, a failed upgrade leaves the manifest and the lock as they were, and the
// previous release stays one `hb rollback` away.
export async function upgrade(project, { only = [], bump = 'minor', activateNow = true, validate = validateRelease, locked = false, health, ignoreUnreadableRuns } = {}) {
  if (locked && only.length) throw new Error('--locked cannot be combined with component updates');
  refuseShared(project, 'upgrade', [...only, ...(bump ? ['--bump', bump] : []), ...(locked ? ['--locked'] : []), ...(!activateNow ? ['--no-activate'] : [])]);
  const active = readActive(project);
  const own = ownCheckout(project);
  const saved = saveReleaseFiles(project, own);
  let switched = false, switchedId = null, restorationAttempted = false;
  const restore = (err) => { restorationAttempted = true; restoreReleaseFiles(project, saved, err); };
  try {
    const { diff } = await lockProject(project, { refresh: !locked, only, locked });
    // Up to date means a release built now, under the active version number, would hold exactly the active content.
    // This also catches edits to checks, policy and settings in the manifest, which change no pin. It also needs this hb to
    // be the one that built or activated the active release: else the release gate refuses, and only a new release clears it.
    let why = null;
    if (active.release) {
      const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-upgrade-'));
      try {
        const probe = await buildRelease(project, { outDir: probeDir, recovery: true });
        const content = JSON.parse(fs.readFileSync(path.join(probe.dir, 'release.json'), 'utf8')).content;
        if (probe.id === active.release && content === active.content) {
          if (releaseOrder(builderIdentity(), active) === 'newer' || (own && active.builder?.sourceContent && builderIdentity().sourceContent !== active.builder.sourceContent)) why = 'the release content is unchanged; a new release records this hb as its builder. ';
        }
        if (probe.id === active.release && content === active.content && own) {
          const version = readProjectManifest(project).version;
          checkSourcePayload(releasePath(project, active.release), active.release, version);
          if (!exists(releasePath(project, active.release))) throw new Error(`active release ${active.release} is missing; restore it or build a new release`);
          checkSourcePayload(statePath(project, 'build', active.release), active.release, version);
          if (!sourceAgrees(project, version)) why = 'checkout version records differ; preparing a new release. ';
        }
        if (probe.id === active.release && content === active.content && !why) {
          restore();
          const ui = await observeUi(project, { health });
          return { upToDate: true, active: ui.active ?? active.release, pin: ui.pin, ui, message: 'nothing newer: a release built now would match the active one' };
        }
      } finally { fs.rmSync(probeDir, { recursive: true, force: true }); }
    }
    const built = await buildRelease(project, { bump });
    const validation = validate(built.dir);
    const failed = validation.results?.filter((r) => !r.ok) ?? [];
    if (!validation.ok) {
      const diagnostics = failed.map((f) => `${f.name}: ${[f.detail, f.cause].filter((s, i, all) => s && all.indexOf(s) === i).join('; ') || 'failed'}`).join('; ');
      restore(new Error(`${built.id} failed validation${diagnostics ? `: ${diagnostics}` : ''}`));
      const ui = await observeUi(project, { health });
      return { release: built.id, lockDiff: diff, activated: false, failed, active: ui.active, pin: ui.pin, ui,
        message: `${built.id} failed validation; nothing was activated, ${active.release ?? 'no release'} stays active, and the original manifest, lock and package metadata are unchanged; the candidate remains built` };
    }
    await checkLedger(project, active, built.dir);
    const result = install(project, built.dir, { activateNow, ignoreUnreadableRuns, onSwitch: (id) => { switched = true; switchedId = id; } });
    const builtPin = readJson(path.join(built.dir, 'release.json'), null)?.tools?.archon?.version ?? null;
    const ui = await observeUi(project, { health });
    const out = {
      release: built.id, lockDiff: diff, activated: activateNow, previous: active.release ?? null, written: result.written ?? 0,
      active: ui.active ?? (activateNow ? built.id : active.release), pin: ui.pin, ui,
      message: activateNow
        ? `${why ?? ''}${built.id} is active. Review the changes, commit and push them; hb rollback returns to ${active.release ?? 'nothing'}.`
        : `${why ?? ''}${built.id} is installed but not active; hb activate ${built.id} switches to it (direct activation is outside the source version-record guarantee).`,
    };
    // The files the person still has to save, as hb apply lists them; a folder that is not a Git work tree has none.
    if (activateNow && git(project, 'rev-parse', '--is-inside-work-tree').stdout.trim() === 'true') out.setup = applySetup(project);
    // The installed release is not the active one: its pin is a plan, never the pinned CLI this project runs.
    if (!activateNow) out.planned = { status: 'planned', release: built.id, pin: builtPin, activated: false };
    return out;
  } catch (err) {
    if (restorationAttempted) throw err;
    releaseFailure(project, saved, switched, switchedId, err);
  }
}

export function formatUpgrade(result) {
  const lines = [];
  for (const line of result.lockDiff ?? []) lines.push(`  ${line}`);
  const failed = result.failed ?? [];
  const shared = new Set(failed.map((f) => f.cause).filter((c, i, all) => c && all.indexOf(c) !== i));
  for (const f of failed) if (!shared.has(f.cause)) lines.push(`  FAIL ${f.name}: ${f.detail}`);
  for (const cause of shared) lines.push(`  FAIL ${cause}`, `    steps: ${failed.filter((f) => f.cause === cause).map((f) => f.name).join(', ')}`);
  lines.push(`active release: ${result.active ?? 'none'}`);
  lines.push(`pinned Archon CLI: ${result.pin ?? 'none'}`);
  if (result.planned) lines.push(`planned release: ${result.planned.release} with Archon ${result.planned.pin ?? 'none'} (installed, not active)`);
  lines.push(uiLine(result.ui));
  lines.push(result.message);
  if (result.setup) lines.push(...setupLines(result.setup));
  return lines.join('\n');
}

// `hb update` refreshes the lock only. Its Archon pin is a candidate: even when it differs from the pinned CLI the
// active release runs, it is reported as planned and never as activated or running.
export async function updateReport(project, { only = [], lock = lockProject, health } = {}) {
  const { diff, lock: resolved } = await lock(project, { refresh: true, only });
  const ui = await observeUi(project, { health });
  const candidate = resolved.components?.archon?.version ?? null;
  return {
    lockFingerprint: resolved.fingerprint,
    changes: diff,
    active: ui.active,
    pin: ui.pin,
    planned: candidate !== null && candidate !== ui.pin ? { status: 'planned', pin: candidate, activated: false } : null,
    ui,
  };
}
