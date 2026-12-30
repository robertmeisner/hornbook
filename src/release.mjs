// hb release (DH-988): one command from a clean integration branch to a pushed activation, in a Hornbook source checkout
// run with its own hb or in a downstream project (DH-1710).
// Five steps, each reported as { step, status, detail }: preflight (writes nothing), the locked activating upgrade, the
// project's release.checks, one commit, one push. A failure before the commit with shutdown confirmed puts the previous release back; after the
// commit nothing is undone, and the report names the commands that finish it. After the push (DH-989) the project's
// release.after commands run, then hb task refresh for each claimed task with no live or paused run, one more line for each.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readPs, runTimed } from '../components/backlog/lib/process-tree.mjs';
import { ADMITTED_ENV, CUSTODY_ENV } from '../components/backlog/lib/heavy-checks.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { pushWorkflowRefs } from '../components/backlog/lib/remotes.mjs';
import { applySetup } from './apply.mjs';
import { changedPaths } from './setup-files.mjs';
import { taskScript } from './task-branch.mjs';
import { blocking, journals, permission, targetLock, withLock } from './integrate.mjs';
import { laneStatus } from './lane.mjs';
import { checkLimitSeconds, loadManifest } from './manifest.mjs';
import { lockName, manifestName, statePath, stateRel } from './names.mjs';
import { readActive, releasePath, rollback } from './project.mjs';
import { listRuns } from './pump.mjs';
import { ownCheckout, restoreReleaseFiles, saveReleaseFiles, sourceCheckout, sourceVersionRecords } from './source-release.mjs';
import { goalReviewRefusal, readGoals, upgrade, validationLines } from './upgrade.mjs';
import { git, readJson, run } from './util.mjs';

const tail = (text, lines = 20, chars = 2000) => String(text ?? '').trimEnd().split('\n').slice(-lines).join('\n').slice(-chars);
const under = (file, dir) => file === dir || file.startsWith(`${dir}/`);

// The ledger's integration branch, read as scripts/sync-legacy-integration.mjs does: never from an earlier fetch.
function ledgerIntegration(project) {
  const read = taskScript(project, ['list', '--json'], { env: { ...process.env, HB_FETCH_WINDOW: '0' } }).settings;
  if (typeof read?.integration !== 'string' || !read.integration) throw new Error('integration is not set in the ledger');
  return read.integration;
}

// A check or a post-release command runs through the shell in the checkout and is ended, with its process tree, at the limit.
async function runCheck(command, { cwd, seconds, env }) {
  const timeout = Math.max(1, Math.min(0x7fffffff, Math.ceil(seconds * 1000)));
  const options = { cwd, env: { ...process.env, ...env }, timeout, allowFail: true };
  if (process.platform === 'win32') return windowsCheck(command, options);

  // runTimed sends SIGKILL to the detached group before collecting output.
  const r = runTimed(command, [], { ...options, shell: true, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const timedOut = r.error?.code === 'ETIMEDOUT';
  const shutdownUnresolved = r.status !== 0 && !(await groupStopped(r.pid));
  return { ok: r.status === 0, exitCode: r.status, timedOut, shutdownUnresolved, output: `${r.stdout}${r.stderr}` };
}

async function groupStopped(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  // Reserve the last two seconds for readPs's own timeout.
  const deadline = performance.now() + 1000;
  do {
    try { process.kill(-pid, 0); } catch (e) { return e.code === 'ESRCH'; }
    // A zombie can keep the group present, but can no longer touch release files.
    const rows = readPs(['-A', '-o', 'pgid=', '-o', 'state=']);
    if (!rows) return false;
    const groups = rows.trim().split('\n').map(line => line.trim().split(/\s+/));
    if (groups.every(([group, state]) => /^\d+$/.test(group) && state && (+group !== pid || /^[ZX]/.test(state)))) return true;
    await delay(50);
  } while (performance.now() < deadline);
  return false;
}

function windowsCheck(command, options) {
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = Buffer.from(fs.readFileSync(new URL('./release-job.ps1', import.meta.url), 'utf8'), 'utf16le').toString('base64');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-release-'));
  const result = path.join(dir, 'status');
  try {
    // The job enforces the command limit. The outer watchdog bounds supervisor setup and cleanup.
    const input = JSON.stringify({ command, limit: options.timeout, result });
    const r = run(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
      ...options, input, timeout: options.timeout + 10000,
    });
    const status = fs.existsSync(result) ? fs.readFileSync(result, 'utf8') : '';
    return jobResult(status, r);
  } catch (error) {
    return { ok: false, shutdownUnresolved: true, output: error.message };
  } finally {
    try { fs.rmSync(result, { force: true }); fs.rmdirSync(dir); } catch { /* preserve the shutdown report */ }
  }
}

// A successful supervisor exit alone says nothing about the shell or its descendants.
export function jobResult(status, r) {
  const timedOut = ['timeout', 'unresolved'].includes(status) || r.error?.code === 'ETIMEDOUT';
  const exit = r.ok && /^(-?\d+)(:unresolved)?$/.exec(status);
  const exitCode = exit ? Number(exit[1]) : null;
  const shutdownUnresolved = timedOut ? status !== 'timeout' : !exit || !!exit[2];
  return { ok: exitCode === 0 && !timedOut && !shutdownUnresolved, exitCode, timedOut, shutdownUnresolved, output: `${r.stdout}${r.stderr}` };
}

// An unfinished integration or an open lane for the branch pins origin's head, so no push goes while one is open.
function openWork(project, branch) {
  const open = journals(project).filter(({ j }) => j.integration === branch && blocking(j));
  if (open.length) return `an integration for ${open.map(({ j }) => `${j.task} into ${j.integration}`).join(', ')} is unfinished; finish or close it first`;
  const lane = laneStatus(project);
  return lane.lane && !lane.recorded && lane.integration === branch ? `lane ${lane.lane} for ${branch} is open; land or drop it first` : null;
}

const originTip = (project, branch) => {
  const listed = git(project, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`);
  return listed.ok ? listed.stdout.split(/\s+/)[0] || null : undefined;
};

// The release commands the active release was built with, or null for a release built before they were recorded.
function recordedCommands(project, id) {
  try {
    const record = readJson(path.join(releasePath(project, id), 'release.json')).release;
    if (!record || typeof record !== 'object') return null;
    return { checks: record.checks ?? {}, after: Array.isArray(record.after) ? record.after : [] };
  } catch { return null; }
}

// Every release command that differs from the record, by name and text for checks and by position and text for after.
function changedCommands(recorded, current) {
  const changes = [];
  const checks = Object.entries(current.checks);
  const was = Object.entries(recorded.checks);
  for (let i = 0; i < Math.max(checks.length, was.length); i++) {
    const [name, command] = checks[i] ?? [];
    const [oldName, oldCommand] = was[i] ?? [];
    if (name === undefined) changes.push(`removed check "${oldName}"`);
    else if (oldName === undefined) changes.push(`new check "${name}": ${command}`);
    else if (name !== oldName || command !== oldCommand) changes.push(`changed check "${name}": ${command} (was "${oldName}": ${oldCommand})`);
  }
  for (let i = 0; i < Math.max(current.after.length, recorded.after.length); i++) {
    if (current.after[i] === recorded.after[i]) continue;
    changes.push(current.after[i] === undefined ? `removed release.after command ${i + 1}: ${recorded.after[i]}`
      : `changed release.after command ${i + 1}: ${current.after[i]}${recorded.after[i] === undefined ? ' (new)' : ` (was: ${recorded.after[i]})`}`);
  }
  return changes;
}

// A version-only edit of the manifest: the same settings as HEAD's with any version.
function versionOnly(project) {
  const file = manifestName(project);
  const shown = git(project, 'show', `HEAD:${file}`);
  const bare = (text) => { const m = JSON.parse(text); delete m.version; return JSON.stringify(m); };
  try { return shown.ok && bare(shown.stdout) === bare(fs.readFileSync(path.join(project, file), 'utf8')); } catch { return false; }
}

// Everything that can refuse the release, before anything is written. Throws the cause.
function preflight(project, { actor, bump, acceptReleaseCommands, io }) {
  if (!actor) throw new Error('--as <host>:<name> is required: an actor that integration.allow names');
  if (!['patch', 'minor', 'major'].includes(bump)) throw new Error(`--bump must be patch, minor or major, not "${bump}"`);
  if (sourceCheckout(project) && !ownCheckout(project)) throw new Error('hb release works only in a Hornbook source checkout, run with that checkout\'s own hb; a downstream project updates with hb upgrade');
  if (git(project, 'rev-parse', '--is-inside-work-tree').stdout.trim() !== 'true') throw new Error('this folder is not a Git work tree');
  const manifest = loadManifest(project, { offline: true });
  const previous = readActive(project).release;
  if (!previous) throw new Error('no release is active, so none could be put back after a failure; run hb apply first');
  const branch = io.integration(project);
  const onBranch = git(project, 'symbolic-ref', '--quiet', '--short', 'HEAD').stdout.trim();
  if (onBranch !== branch) throw new Error(`HEAD is on ${onBranch || 'no branch (detached)'}, not ${branch}, the ledger's integration branch; check ${branch} out first`);
  const head = git(project, 'rev-parse', 'HEAD').stdout.trim();
  const tip = originTip(project, branch);
  if (tip === undefined) throw new Error('cannot read origin');
  if (tip === null) throw new Error(`origin has no ${branch}`);
  if (tip !== head) throw new Error(`${branch} is at ${head.slice(0, 12)} here but at ${tip.slice(0, 12)} on origin; the release would publish other commits or miss new ones. Fetch origin, then merge it or push your commits, so both are equal first`);
  const allowed = permission(project, tip, branch, actor);
  if (!allowed.ok) throw new Error(`${actor} may not release to ${branch}: ${allowed.reason}`);
  const open = openWork(project, branch);
  if (open) throw new Error(open);
  // A changed release command is a visible decision: the commands run through the shell, so the difference from what the
  // active release was built with refuses before any check unless the caller accepts it.
  const commands = { checks: manifest.release?.checks ?? {}, after: manifest.release?.after ?? [] };
  const recorded = recordedCommands(project, previous);
  if (recorded && !acceptReleaseCommands) {
    const changes = changedCommands(recorded, commands);
    if (changes.length) throw new Error(`the manifest's release commands differ from ${previous}'s record: ${changes.join('; ')}. Pass --accept-release-commands to release with them; the next release records them`);
  }
  const include = manifest.release?.include ?? [];
  const stray = [...changedPaths(project).keys()].filter((f) => !include.some((dir) => under(f, dir)) && !(f === manifestName(project) && versionOnly(project)));
  if (stray.length) throw new Error(`${stray.length} path${stray.length === 1 ? ' is' : 's are'} changed or untracked and ${stray.length === 1 ? 'is' : 'are'} neither a release.include path nor a version-only edit of ${manifestName(project)}: ${stray.slice(0, 10).join(', ')}${stray.length > 10 ? ', ...' : ''}; commit, stash or remove ${stray.length === 1 ? 'it' : 'them'} first`);
  const refusal = bump !== 'patch' && goalReviewRefusal(bump, io.goals(project));
  if (refusal) throw new Error(refusal);
  return { branch, head: tip, previous, include, own: ownCheckout(project), ...commands, limit: checkLimitSeconds(manifest),
    detail: `${branch} equals origin (${tip.slice(0, 12)}), integration.allow names ${actor}, no integration or lane is open, ${previous} is active${recorded ? '' : ` but records no release commands, so the manifest's were not compared`}` };
}

// Stages the upgrade's own setup paths and the release records, then makes the one commit. Past the commit nothing here throws.
// A downstream project's package files and guide are its own, never a release record.
function commit(project, result, include, own) {
  // The setup's Git argument lists run without a shell (DH-2225); a failure names the printed command.
  const setup = result.setup ?? applySetup(project);
  for (const [i, args] of (setup.gitArgs ?? []).entries()) {
    const r = run('git', args, { cwd: project, allowFail: true });
    if (!r.ok) throw new Error(`${setup.commands[i]}: ${tail(r.stderr, 5) || `exited ${r.status}`}`);
  }
  const records = [manifestName(project), lockName(project), ...(own ? sourceVersionRecords : [])];
  const add = [...changedPaths(project).keys()].filter((f) => records.includes(f) || include.some((dir) => under(f, dir)));
  const staged = add.length ? git(project, 'add', '-A', '--', ...add.map((f) => `:(literal)${f}`)) : { ok: true };
  if (!staged.ok) throw new Error(`git add: ${tail(staged.stderr, 5)}`);
  const made = git(project, 'commit', '-q', '-m', `Activate ${result.release}`);
  if (!made.ok) throw new Error(`git commit: ${tail(made.stderr || made.stdout, 8)}`);
  return { sha: git(project, 'rev-parse', 'HEAD').stdout.trim(), left: [...changedPaths(project).keys()] };
}

// Only the push is under the target lock: the lock is synchronous and the release is not.
function publish(project, branch) {
  return withLock(targetLock(project, branch), () => {
    const open = openWork(project, branch);
    if (open) throw new Error(open);
    const pushed = pushWorkflowRefs(project, routeGit, [], [branch]);
    if (!pushed.ok) throw new Error(`git push origin ${branch} was refused: ${tail(pushed.err || pushed.out, 8)}`);
  });
}

// The commands that finish a release whose commit stays local, with the fetch and merge when origin's branch has moved.
function finishing(project, { branch, head, id, sha }) {
  const moved = originTip(project, branch) !== head;
  return `commit ${sha.slice(0, 12)} stays on ${branch} and ${id} stays active. To finish:\n  ${moved ? `git fetch origin\n  git merge origin/${branch}\n  ` : ''}git push origin ${branch}`;
}

// The claims of the ledger's brief, each with its task and whether that task is paused; the live runs are read as hb pump reads them.
const briefClaims = (project) => taskScript(project, ['brief', '--json']).claims ?? [];
const refreshTask = (project, id, actor) => taskScript(project, ['refresh', id, '--as', actor, '--json'], { timeout: 5 * 60000 });

// Each release.after command, in order, with the release facts in its environment. The first that fails stops the list.
async function runAfter(project, { x, p, env, step }) {
  for (const [i, command] of p.after.entries()) {
    const t = performance.now();
    let r;
    try { r = await x.command(command, { cwd: project, seconds: p.limit, env }); } catch (e) { r = { ok: false, output: e.message }; }
    const seconds = ((performance.now() - t) / 1000).toFixed(1);
    if (r.ok) { step('after', 'ok', `${command} (${seconds} s)`); continue; }
    const rest = p.after.slice(i + 1);
    step('after', 'failed', `${command} ${r.timedOut ? `ran past its limit of ${p.limit} s` : `exited ${r.exitCode ?? 'with no status'}`} after ${seconds} s;${r.shutdownUnresolved ? ' shutdown unresolved;' : ''} end of its output:\n${tail(r.output)}\nnot run: ${rest.length ? rest.join('; ') : 'no later command'}, and no claimed task branch was refreshed; the pushed release stays`);
    return false;
  }
  return true;
}

// The run ids runs.jsonl records a settled verdict for, read as hb pump reads them. A missing file records none.
function recordedRuns(project) {
  const out = new Set();
  let text = '';
  try { text = fs.readFileSync(statePath(project, 'runs.jsonl'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of text.split('\n')) {
    try { const r = JSON.parse(line); if (r?.run && ['passed', 'blocked'].includes(r.verdict)) out.add(r.run); } catch { /* a blank or partial line */ }
  }
  return out;
}

// hb pump checks, and so publishes, a run that ended within this window (its RECENT_MS); an older one is never published by it.
const PUBLISH_WINDOW_MS = 24 * 60 * 60 * 1000;

// Whether the task's newest hornbook-task run ended recently with no recorded verdict: its result is not published yet.
function unpublished(runs, id, recorded, now) {
  const last = runs.filter((r) => r.workflow === 'hornbook-task' && r.task === id).sort((a, b) => b.started - a.started)[0];
  return !!last && ['completed', 'failed'].includes(last.status) && !recorded.has(last.id) && now - last.ended <= PUBLISH_WINDOW_MS;
}

// hb task refresh for each claimed task without a live or paused run or an ended build whose result is not yet recorded (a run publishes
// its own branch when it is recorded, and a refresh pushed meanwhile can make that publish a non-fast-forward). One line for
// each task; nothing here fails the release, which is pushed.
async function refreshClaimed(project, { x, actor, step }) {
  let tasks, runs = [], recorded = new Set(), paused = new Set();
  try {
    tasks = await x.claims(project);
    if (tasks.length) { runs = await x.runs(project); recorded = await x.recorded(project); paused = new Set(await x.paused(project)); }
  } catch (e) {
    return step('refresh', 'skipped', `the claimed tasks or the runs could not be read (${String(e.message).split('\n')[0].slice(0, 300)}); no task branch was refreshed. Run hb task refresh <id> --as ${actor} for each claimed task with no live run`);
  }
  for (const id of tasks) {
    // A person paused it to keep its branch, run and claim as they are (DH-1639).
    if (paused.has(id)) { step('refresh', 'skipped', `${id}: it is paused, so its branch was left as it is; after it is resumed, run hb task refresh ${id} --as ${actor}`); continue; }
    // A paused run of any workflow resumes on the task's branch and publishes it when it ends, as checkTaskBranchForRun keeps it.
    const held = runs.find((r) => r.status === 'paused' && r.task === id);
    if (held) { step('refresh', 'skipped', `${id}: run ${held.id} is paused, so its branch was left as it is; after the run is resumed and has ended, run hb task refresh ${id} --as ${actor}`); continue; }
    if (runs.some((r) => r.live && r.task === id) || unpublished(runs, id, recorded, x.now())) { step('refresh', 'skipped', `${id}: a run is live, so its branch was not refreshed; when the run ends, run hb task refresh ${id} --as ${actor}`); continue; }
    try {
      const r = await x.refresh(project, id, actor);
      const note = r?.outcome === 'pushed' ? `: ${r.release?.from} -> ${r.release?.to}` : r?.outcome === 'no-op' ? ': its branch already names the active release' : '';
      step('refresh', r?.outcome ?? 'unknown', `${id} (${r?.stage ?? 'stage unknown'})${note}`);
    } catch (e) {
      const why = String(e.message).split('\n')[0].replace(/^(task [a-z]+: )+/, '').slice(0, 300);
      if (/conflicts in/.test(e.message)) {
        // `needs` is the request the pump lists for the task (DH-2980).
        const needs = `${id} stays claimed with its branch on the old release: ${why.split(';')[0]}; hb task refresh ${id} --as ${actor} prints the steps that resolve it by hand`;
        step('refresh', 'conflict', `NEEDS COORDINATOR: ${needs}`, { task: id, needs });
      }
      else step('refresh', 'refused', `${id}: ${why}`);
    }
  }
}

// A release that stopped before the push ran none of this; it says what is still to be run by hand after the push. Silent
// when nothing is configured and no task is claimed, so a project that uses neither sees no new line.
async function stoppedBefore(project, { x, p, actor, env, step }) {
  let tasks = null, paused = [], unread = '';
  try { tasks = await x.claims(project); } catch { /* unread: said below, as if some were claimed */ }
  if (!p.after.length && tasks?.length === 0) return;
  // A paused task keeps its branch as it is (DH-1639), so it is named on its own line and never on the refresh list.
  if (tasks?.length) try { paused = await x.paused(project); } catch (e) { unread = `\nthe paused tasks could not be read (${String(e.message).split('\n')[0].slice(0, 300)}); leave every paused task as it is until it is resumed`; tasks = null; }
  const refresh = tasks?.filter((id) => !paused.includes(id));
  const facts = Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ');
  step('after', 'skipped', `release.after and the refresh of claimed task branches need the push, so neither ran. After the push by hand, run them by hand:${p.after.length ? `\nwith ${facts} set, in the checkout, in order:\n  ${p.after.join('\n  ')}` : ''}\nhb task refresh <id> --as ${actor} for each claimed task with no live run${refresh?.length ? `: ${refresh.join(', ')}` : ''}${tasks?.filter((id) => paused.includes(id)).map((id) => `\n${id}: it is paused, so its branch was left as it is; after it is resumed, run hb task refresh ${id} --as ${actor}`).join('') ?? ''}${unread}`);
}

// acceptReleaseCommands runs the manifest's release commands when they differ from the active release's record (the
// --accept-release-commands flag); without it such a difference refuses in the preflight.
// io: { integration(project), goals(project), upgrade(project, opts), rollback(project, opts), check(command, { cwd, seconds }),
// command(command, { cwd, seconds, env }), claims(project), paused(project), runs(project), recorded(project), now(), refresh(project, id, actor) } stand in for the
// ledger read, the goal questions and reviews (hb task goals show --json), the upgrade, the rollback, the check runner, the post-release command runner, the claimed task ids,
// the paused ones among them, the project's runs, the run ids with a recorded verdict, the clock in ms and hb task refresh. Returns the steps; a step with status 'failed' means exit 1. Statuses: ok, failed,
// skipped (--no-push, a live run, a paused run, a paused task), unchanged (nothing newer, nothing released); a refresh line carries hb task refresh's own
// outcome (pushed, no-op, ineligible, ...), refused or conflict, and none of those fails the release.
export async function release(project, { actor, bump = 'patch', push = true, acceptReleaseCommands = false, io = {} } = {}) {
  let brief; // the brief is read once for the claimed ids and the paused ones among them
  const claims = (q) => (brief ??= briefClaims(q));
  const x = { integration: ledgerIntegration, goals: readGoals, upgrade, rollback, check: runCheck, command: runCheck,
    claims: (q) => [...new Set(claims(q).map((c) => c.task))], paused: (q) => claims(q).filter((c) => c.paused).map((c) => c.task), runs: listRuns, recorded: recordedRuns, now: Date.now, refresh: refreshTask, ...io };
  const steps = [];
  const step = (name, status, detail = '', more) => steps.push({ step: name, status, detail, ...more });
  let p;
  try { p = preflight(project, { actor, bump, acceptReleaseCommands, io: x }); } catch (e) { step('preflight', 'failed', e.message); return steps; }
  step('preflight', 'ok', p.detail);
  // The tracked tree must equal the pre-call tree after a failure: the records the upgrade rewrites, and the two state files an activation and its rollback rewrite.
  const saved = saveReleaseFiles(project, p.own);
  for (const rel of ['active.json', 'ledger.json'].map((f) => stateRel(project, f))) saved[rel] = fs.existsSync(path.join(project, rel)) ? fs.readFileSync(path.join(project, rel)) : null;

  // The failed step, then the previous release back, then the saved files. The files are restored only after a successful
  // rollback: restored over a candidate that stays active, they would name the previous release while its files are on disk.
  const abandon = (name, detail, shutdownUnresolved) => {
    step(name, 'failed', detail);
    if (shutdownUnresolved) return step('rollback', 'failed', `rollback blocked: shutdown unresolved. The candidate stays active with its records and nothing was restored. Only after verifying shutdown of the command and its children, run hb rollback --to ${p.previous} by hand, then check git status and git diff`);
    const id = readActive(project).release;
    if (id === p.previous) return; // never switched: the upgrade restored its own records
    try { x.rollback(project, { to: p.previous }); } catch (e) {
      return step('rollback', 'failed', `${e.message}\n${id} stays active with its records and nothing was restored. Run hb rollback --to ${p.previous} by hand, then check git status and git diff`);
    }
    try { restoreReleaseFiles(project, saved, new Error(`${p.previous} is active again`)); } catch (e) { return step('rollback', 'failed', e.message); }
    step('rollback', 'ok', `${p.previous} is active again; restored ${Object.keys(saved).join(', ')}. To release again, set "version" in ${manifestName(project)} to ${id.slice(id.lastIndexOf('-') + 1)} (${id} keeps its ID and its retained folders), then run hb release --bump patch`);
  };

  let result;
  // The release stages and commits once in commit(); a staged setup here would break its rollback paths. The pump runs
  // this after a landing, which never downloads, so a tool this machine lacks fails the checks instead.
  try { result = await x.upgrade(project, { bump, locked: true, stageSetup: false, fetchTools: false }); } catch (e) { abandon('upgrade', e.message); return steps; }
  if (result?.upToDate) { step('upgrade', 'unchanged', `nothing was released: ${result.message}`); return steps; }
  if (result?.activated !== true) {
    abandon('upgrade', [result?.message ?? 'the upgrade activated no release', ...validationLines(result?.failed)].join('\n'));
    return steps;
  }
  step('upgrade', 'ok', `${result.release} is active; ${p.previous} was active`);

  const timings = [];
  const checks = Object.entries(p.checks);
  if (checks.length) {
    // DH-2206: release checks are short and every launch waits on them, so they take no slot and never queue; they run
    // as admitted, so the project's test command inside them takes none either, and carry no other check's custody.
    // An undefined value drops the inherited custody marker from the child's environment.
    const env = { [ADMITTED_ENV]: '1', [CUSTODY_ENV]: undefined };
    for (const [name, command] of checks) {
      const t = performance.now();
      let r;
      try { r = await x.check(command, { cwd: project, seconds: p.limit, env }); } catch (e) { r = { ok: false, output: e.message }; }
      const seconds = ((performance.now() - t) / 1000).toFixed(1);
      if (!r.ok) { abandon('checks', `${name} (${command}) ${r.timedOut ? `ran past its limit of ${p.limit} s` : `exited ${r.exitCode ?? 'with no status'}`} after ${seconds} s;${r.shutdownUnresolved ? ' shutdown unresolved;' : ''} end of its output:\n${tail(r.output)}`, r.shutdownUnresolved); return steps; }
      timings.push(`${name} ${seconds} s`);
    }
  }
  step('checks', 'ok', timings.join(', ') || 'none set in release.checks');

  let made;
  try { made = commit(project, result, p.include, p.own); } catch (e) { git(project, 'reset', '-q'); abandon('commit', e.message); return steps; }
  step('commit', 'ok', `${made.sha.slice(0, 12)} Activate ${result.release}${made.left.length ? `; changed but not staged: ${made.left.join(', ')}` : ''}`);

  const where = { branch: p.branch, head: p.head, id: result.release, sha: made.sha };
  const env = { HB_RELEASE: result.release, HB_RELEASE_COMMIT: made.sha, HB_RELEASE_BRANCH: p.branch, HB_RELEASE_ACTOR: actor };
  const post = { x, p, actor, env, step };
  if (!push) { step('push', 'skipped', `--no-push; ${finishing(project, where)}`); await stoppedBefore(project, post); return steps; }
  try { publish(project, p.branch); } catch (e) { step('push', 'failed', `${e.message}\n${finishing(project, where)}`); await stoppedBefore(project, post); return steps; }
  step('push', 'ok', `origin's ${p.branch} is ${made.sha.slice(0, 12)}`);
  if (await runAfter(project, post)) await refreshClaimed(project, post);
  return steps;
}

export const formatRelease = (steps) => steps.map(({ step, status, detail }) => `${step}: ${status}${detail ? ` - ${detail.replaceAll('\n', '\n  ')}` : ''}`).join('\n');
