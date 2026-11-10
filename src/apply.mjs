import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gone, installTools as installPinnedTools } from './archon.mjs';
import { buildRelease, releaseId } from './build.mjs';
import { doctor as inspect } from './doctor.mjs';
import { initProject } from './edit.mjs';
import { readRuns } from './evidence.mjs';
import { loadManifest } from './manifest.mjs';
import { install, readActive, readLedger, readPending, readRelease, syncLocal, verify } from './project.mjs';
import { exists, git, readJson, writeJson } from './util.mjs';
import { toolInstalled } from './tools.mjs';

export function adoptBacklog(dir) {
  const script = path.join(dir, '.harness/bin/task.mjs');
  if (!exists(script)) return null;
  const res = spawnSync(process.execPath, [script, 'init', '--adopt', '--json'], { cwd: dir, encoding: 'utf8', windowsHide: true });
  return res.status === 0 ? JSON.parse(res.stdout) : { warning: `backlog checkout not set up: ${res.stderr.trim()}` };
}

function prefix(name) {
  const parts = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return (parts.length > 1 ? parts.slice(0, 4).map((p) => p[0]).join('') : (parts[0] ?? 'TASK').slice(0, 4)).toUpperCase();
}

// A release that no recorded state names may be discarded and rebuilt at the same version. Unreadable or malformed
// state counts as a name, so a damaged file never loses a release a run or a rollback may still need.
function neverActivated(project, id) {
  try {
    const active = readActive(project);
    if (active.release === id || (active.history ?? []).some((h) => h?.release === id || h?.from === id)) return false;
    if (readLedger(project).release === id) return false;
    if (readPending(project)?.target === id) return false;
    const runs = readRuns(path.join(project, '.harness/runs.jsonl'));
    return runs.malformed === 0 && !runs.lines.some((line) => line?.release === id);
  } catch { return false; }
}

export async function applyProject(project, { force, actor, installTools = installPinnedTools, doctor = inspect } = {}) {
  if (!exists(path.join(project, 'harness.json'))) initProject(project, {});
  const workTree = git(project, 'rev-parse', '--is-inside-work-tree');
  if (!workTree.ok || workTree.stdout.trim() !== 'true') throw new Error('not a git work tree; run git init, then hb init --local-remote');
  if (!git(project, 'remote', 'get-url', 'origin').ok) throw new Error('no origin remote; run hb init --local-remote or git remote add origin');
  const manifest = loadManifest(project);
  if (!Object.keys(manifest.checks ?? {}).length) throw new Error('no checks; set checks in harness.json');
  const modified = verify(project).filter((p) => p.startsWith('modified:'));
  if (modified.length) throw new Error(`apply refused, nothing written:\n  ${modified.join('\n  ')}`);
  const id = releaseId(manifest);
  const leftovers = [path.join(project, '.harness/build', id), path.join(project, '.harness/releases', id)];
  let replaced = null;
  if (leftovers.some((dir) => exists(dir)) && neverActivated(project, id)) {
    for (const dir of leftovers) fs.rmSync(dir, { recursive: true, force: true });
    replaced = id;
  }
  const built = await buildRelease(project);
  const activation = install(project, built.dir, { force });
  const release = readRelease(project, readActive(project).release).release;
  const state = path.join(project, '.harness/providers.json');
  const uiFile = path.join(project, '.harness/ui.json');
  let ui = readJson(uiFile, null);
  if (ui && gone(ui.pid)) { fs.rmSync(uiFile); ui = null; }
  const record = readJson(state, { registered: [] });
  let restart = record.pending && ui && record.pending.pid === ui.pid ? ui : null;
  const warning = () => restart && `Restart hb ui server pid ${restart.pid} on port ${restart.port} to load newly registered providers.`;
  const onProvider = (provider) => {
    if (record.registered.includes(provider)) return;
    record.registered.push(provider);
    if (ui) { record.pending = ui; restart = ui; }
    writeJson(state, record);
  };
  const missingTools = Object.entries(release.tools ?? {}).some(([name, tool]) => !toolInstalled(name, tool));
  const localFile = path.join(project, '.harness/local.json');
  const previousLocal = exists(localFile) ? fs.readFileSync(localFile, 'utf8') : null;
  const hadBacklog = exists(path.join(project, 'backlog/.git'));
  const registeredBefore = record.registered.length;
  let tools;
  try { tools = await installTools(project, { onProvider }); }
  catch (err) { if (warning()) console.error(warning()); throw err; }
  const local = syncLocal(project);
  const script = path.join(project, '.harness/bin/task.mjs');
  let backlog = null;
  if (exists(script)) {
    const user = os.userInfo().username.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'unknown';
    const res = spawnSync(process.execPath, [script, 'init', '--prefix', prefix(manifest.name ?? ''), '--as', actor ?? process.env.HB_ACTOR ?? `human:${user}`, '--json'], { cwd: project, encoding: 'utf8', windowsHide: true });
    if (res.status !== 0) throw new Error(`backlog init failed: ${res.stderr.trim()}`);
    backlog = JSON.parse(res.stdout);
  }
  const report = doctor(project);
  const { manual, nextSteps, nextStepsNote } = report;
  const restartWarning = warning();
  if (record.pending) { delete record.pending; writeJson(state, record); }
  const noop = Boolean(activation.noop && !missingTools && registeredBefore === record.registered.length && previousLocal === fs.readFileSync(localFile, 'utf8') && (hadBacklog || !exists(script)));
  return { ...activation, noop, replaced, tools, providers: release.archon?.providers ?? (release.archon?.provider ? [release.archon.provider] : []), local, backlog, restartWarning, manual, nextSteps, nextStepsNote };
}

export function printApply(result) {
  if (result.replaced) console.log(`Replaced never-activated ${result.replaced}.`);
  console.log(result.noop ? 'Nothing added or changed.' : `Activated ${result.id}.`);
  if (!result.noop) {
    console.log(`Tools: ${Object.keys(result.tools).join(', ') || 'none'}`);
    console.log(`Providers: ${result.providers.join(', ') || 'none'}`);
    if (result.backlog) console.log(`Backlog: ${result.backlog.ledger}`);
  }
  if (result.restartWarning) console.log(result.restartWarning);
  console.log('Manual steps:');
  for (const step of result.manual ?? []) console.log(`  ${step}`);
}
