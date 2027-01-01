// hb uninstall --all (DH-886, DH-887): what hb keeps outside the project folder, listed first by plan() and removed by apply()
// only on --yes: the project's run worktrees, its local hb/ branches and its Archon workspace folder, then (after the
// origin steps) its hb branches on origin, the local remote and the project's files and records. Origin is deleted from
// only when it is exactly the folder hb init --local-remote derives for this project.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { pushWorkflowRefs } from '../components/backlog/lib/remotes.mjs';
import { runsHolding } from './activation.mjs';
import { activeRelease, archonBin, archonProjects } from './archon.mjs';
import { operatorCli } from './archon-cli.mjs';
import { archonBase, ENGINE_DIR, engineHome } from './archon-home.mjs';
import { forgetProject, listedProjects, projectsFile } from './changes.mjs';
import { dirty, innerRepository, removeWorktree, worktrees } from './clean.mjs';
import { deliverablesHeld } from './deliverables.mjs';
import { ignoredMedia } from './ignored-media.mjs';
import { localRemotePath } from './edit.mjs';
import { dropPairs, notesFile, pairsHere } from './project-notes.mjs';
import { shellArg, uninstall, uninstallCounts } from './project.mjs';
import { exists, git, quotePs, storeDir, unlockFolders, walk } from './util.mjs';
import { startEnv } from './identity.mjs';
import { key, real, sizeText, workspaceFolders } from './run-records.mjs';

// A failed git command in one line: the error when git could not be started, else the lines that give git's cause (not the
// hint: lines, which advise --force), else its last line.
export const tail = (r) => {
  if (r.error) return r.error.message;
  const lines = ((r.stderr ?? r.err) || (r.stdout ?? r.out)).trim().split('\n').map((l) => l.trim());
  const cause = lines.filter((l) => /^(remote:|fatal:|error:|!)/.test(l));
  return (cause.length ? cause.join('; ') : lines.pop()) || `exited ${r.status}`;
};
// git's refusal is its first line; the lines after it advise --force, which hb never uses.
const refusal = (r) => ((r.stderr || r.stdout).trim().split('\n')[0] || `exited ${r.status}`).replace(/^fatal: /, '').replace(/;$/, '');

// Hold Git's ref lock while checking the type: an OID alone also matches a symbolic ref's target.
const DELETE_DIRECT = `
const { spawn, spawnSync } = require('node:child_process');
const readline = require('node:readline');
const [project, ref, sha] = process.argv.slice(1);
const child = spawn('git', ['update-ref', '--stdin'], { cwd: project, windowsHide: true });
let error = '', reason = '', checked = false;
child.stderr.setEncoding('utf8');
child.stderr.on('data', (s) => { error += s; });
child.stdin.on('error', (e) => { reason ||= e.message; });
child.on('error', (e) => { reason ||= e.message; });
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  if (line !== 'prepare: ok' || checked) return;
  checked = true;
  // Keep trace output out of stderr so a real ref-read error still aborts the transaction.
  const env = { ...process.env, GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_TRACE')) env[key] = '0';
  const r = spawnSync('git', ['symbolic-ref', '-q', '--no-recurse', ref], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  if (r.status === 0) reason = 'symbolic ref; not removed';
  else if (r.status !== 1 || r.stderr) reason = 'cannot read ref: ' + (r.error?.message || r.stderr?.trim() || 'git failed');
  child.stdin.end(reason ? 'abort\\n' : 'commit\\n');
});
child.on('close', (status) => {
  console.log(JSON.stringify({ ok: status === 0 && checked && !reason, reason: reason || error.trim() || 'git did not prepare the deletion' }));
});
child.stdin.write('start\\noption no-deref\\ndelete ' + ref + ' ' + sha + '\\nprepare\\n');
`;
const deleteDirect = (project, name, sha) => {
  const r = spawnSync(process.execPath, ['--input-type=commonjs', '-e', DELETE_DIRECT, project, `refs/heads/${name}`, sha], { encoding: 'utf8', ...startEnv(), windowsHide: true });
  if (r.status !== 0) return { ok: false, reason: r.error?.message || (r.stderr || '').trim() || `exited ${r.status}` };
  try { return JSON.parse(r.stdout); } catch { return { ok: false, reason: 'could not read Git transaction result' }; }
};
// Whether a ref that outlives the uninstall reaches sha: a tag, a local branch that is not in doomed (the local hb/ branches
// --yes deletes before the origin steps), or a remote-tracking ref of a remote other than origin (`git remote remove origin`
// deletes origin's). An unreferenced commit, refs/hb/integrate/*, refs/stash, a commit the repository lacks and any git error are lacked.
const holds = (project, sha, doomed) => {
  const r = git(project, 'for-each-ref', '--contains', sha, '--format=%(refname)%09%(symref)', 'refs/heads', 'refs/tags', 'refs/remotes');
  return r.ok && r.stdout.split('\n').some((line) => {
    const [ref, symref] = line.split('\t');
    return !symref && (ref.startsWith('refs/tags/') || (ref.startsWith('refs/heads/') ? !doomed.has(ref.slice('refs/heads/'.length)) : ref.startsWith('refs/remotes/') && !ref.startsWith('refs/remotes/origin/')));
  });
};
// Whether git proves the object is not in the repository: `git cat-file -e` ends with status 1 and nothing on stderr for an
// absent object. Any other result (a git error, or a warning such as an object folder git could not read) proves nothing.
const absent = (project, sha) => { const r = git(project, 'cat-file', '-e', sha); return r.status === 1 && !r.stderr.trim(); };
// The local hb/ branches the plan deletes (those with no keep reason); the plan and the re-read before each origin step both use this set.
const doomedBranches = ({ localBranches = [] }) => new Set(localBranches.filter((b) => !b.keep).map((b) => b.name));
const sizeOf = (dir) => {
  try {
    const bytes = walk(dir, new Set()).reduce((n, f) => n + fs.lstatSync(path.join(dir, f)).size, 0);
    return sizeText(Math.max(bytes, 1024));
  } catch (e) { return `size unknown (${e.code ?? e.message})`; }
};

// The folders Archon makes for a run (as src/archon-gitconfig.mjs reads them).
export function isRunWorktree(dir, platform = process.platform) {
  const name = platform === 'win32' ? dir.replaceAll('\\', '/') : dir;
  return /\/workspaces\/[^/]+\/[^/]+\/worktrees\//.test(name);
}
// The store folders every project on this machine shares: hb names them and their size, and never removes them.
const SHARED = ['tools', 'hosts', 'cache', 'run-bin', 'git', 'sessions', 'locks'];
const archonHome = () => process.env.ARCHON_HOME || path.join(os.homedir(), '.archon');
const commits = (n) => (n === null ? 'commits no other branch holds: unknown' : `${n} commit${n === 1 ? '' : 's'} no other branch holds`);
// Commits sha holds that no other local or remote-tracking branch holds; the branch itself is not "other", and null is no answer.
const unique = (project, sha, branch) => {
  const r = sha ? git(project, 'rev-list', '--count', sha, '--not', ...(branch ? [`--exclude=${branch}`] : []), '--branches', '--remotes') : { ok: false };
  return r.ok ? Number(r.stdout) : null;
};

// The first entry under dir that keeps a workspace folder from being removed: a listed worktree that is still there, or
// anything this repository does not list. Empty folders, and folders holding only them, do not count. gone: the keys of the
// worktrees that are about to be removed, so a plan can look past them.
function leftOver(dir, listed, gone = new Set()) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)); } catch { return null; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    const k = real(p);
    if (gone.has(k)) continue;
    if (listed.has(k)) return { path: p, listed: true };
    if ([...listed].some((w) => w.startsWith(k + path.sep))) { const inner = leftOver(p, listed, gone); if (inner) return inner; continue; }
    if (!e.isDirectory() || walk(p, new Set()).length) return { path: p, listed: false };
  }
  return null;
}
const stays = (left) => (left.listed ? `the worktree ${left.path} is kept` : `${left.path} is not a worktree this repository lists`);
// Why a workspace folder stays: what is left under its worktrees/, else the first run under artifacts/runs/ whose declared
// deliverable has no copy in hb-deliverables/ (DH-1637). Reads only.
function keepWorkspace(dir, project, listed, gone) {
  const left = leftOver(path.join(dir, 'worktrees'), listed, gone);
  if (left) return stays(left);
  const runs = path.join(dir, 'artifacts', 'runs');
  let names;
  try { names = fs.readdirSync(runs).sort(); } catch { return null; }
  for (const name of names) {
    const [held] = deliverablesHeld(path.join(runs, name), project);
    if (held) return `run ${held.run} holds an unsaved deliverable ${held.path}`;
  }
  return null;
}

// The project's run worktrees, its local hb/ branches and its Archon workspace folder, as plan() lists them. Reads git and
// the Archon home only.
function localPlan(project) {
  const all = worktrees(project);
  const here = real(project);
  const mine = all.slice(1).filter((w) => isRunWorktree(w.path));
  const items = mine.map((w) => {
    const present = exists(w.path);
    const changes = present ? dirty(w.path) : null;
    return { path: w.path, branch: w.branch, size: present ? sizeOf(w.path) : 'its folder is gone', changes: Boolean(changes), unique: unique(project, w.sha, w.branch),
      keep: real(w.path) === here ? 'it is the project folder' : changes ?? (present ? innerRepository(w.path) ?? ignoredMedia(project, w.path).reason : null) };
  });
  const removed = new Set(items.filter((w) => !w.keep).map((w) => w.path));
  const held = new Map(all.filter((w) => w.branch && !removed.has(w.path)).map((w) => [w.branch, w.path]));
  const heads = git(project, 'for-each-ref', '--format=%(refname:strip=2)%09%(objectname)%09%(symref)', 'refs/heads/hb/');
  if (!heads.ok) throw new Error(`cannot read the local hb/ branches: ${tail(heads)}; nothing was changed`);
  const branches = heads.stdout.split('\n').filter(Boolean).map((l) => l.split('\t')).map(([name, sha, symref]) => ({ name, sha, unique: unique(project, sha, name), keep: keepBranch(name, held, symref) }));
  const listed = new Set(all.slice(1).map((w) => real(w.path)));
  const gone = new Set(items.filter((w) => !w.keep).map((w) => real(w.path)));
  const workspaces = workspaceFolders(project).map((dir) => ({ dir, size: sizeOf(dir), stays: keepWorkspace(dir, project, listed, gone) }));
  return { worktrees: items, localBranches: branches, workspaces, listed: listedProjects(project).length };
}
// Symbolic refs stay even if a worktree list reports their resolved target instead of the alias.
const keepBranch = (name, held, symref) => (symref ? 'symbolic ref; not removed' : held.has(name) ? `checked out in ${held.get(name)}` : name === 'hb/backlog' ? 'it holds the task ledger the backlog/ worktree uses' : null);

// What plan() reads from origin, and what apply() reads again before each origin step: the URL, whether origin is this
// project's own local remote, its folder, its hb/ branches and why the folder stays. doomed: the local hb/ branches the plan
// deletes, which do not hold a commit. Reads git and origin only; changes nothing.
// An origin that cannot be read throws an error whose `why` is git's cause.
export function readOrigin(project, doomed = new Set()) {
  // git push origin --delete reaches every push target of origin, so every fetch URL and push URL must be the one folder.
  const urls = (...flags) => { const r = git(project, 'remote', 'get-url', ...flags, 'origin'); return r.ok ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : []; };
  const fetchUrls = urls('--all');
  const all = [...new Set([...fetchUrls, ...urls('--push', '--all')])];
  const url = fetchUrls[0] ?? null;
  // A URL (scheme:// or scp-like host:path) is never a folder; a path, a relative one too, is read against the project.
  const isPath = (u) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(u) && !/^[^/\\]{2,}:/.test(u);
  const derived = localRemotePath(project);
  const mine = (u) => isPath(u) && key(path.resolve(project, u)) === key(derived);
  const folder = url !== null && isPath(url) ? path.resolve(project, url) : null;
  const own = url !== null && all.every(mine);
  const present = own && exists(folder);
  let heads = [];
  let tags = [];
  // An own remote whose folder is gone (an earlier run stopped after deleting it) has nothing to read.
  if (url !== null && (!own || present)) {
    const r = git(project, 'ls-remote', '--heads', ...(own ? ['--tags', 'origin'] : ['origin', 'refs/heads/hb/*']));
    if (!r.ok) throw Object.assign(new Error(`cannot read origin ${url}: ${tail(r)}`), { why: tail(r) });
    const refs = r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
    heads = refs.filter(([, ref]) => ref.startsWith('refs/heads/')).map(([sha, ref]) => ({ sha, name: ref.slice('refs/heads/'.length) }));
    // An annotated tag is listed twice: by its tag object, and by the commit under `^{}`, which only marks the tag as annotated.
    const peeled = new Set(refs.filter(([, ref]) => ref.startsWith('refs/tags/') && ref.endsWith('^{}')).map(([, ref]) => ref.slice('refs/tags/'.length, -3)));
    tags = refs.filter(([, ref]) => ref.startsWith('refs/tags/') && !ref.endsWith('^{}')).map(([sha, ref]) => { const name = ref.slice('refs/tags/'.length); return { sha, name, annotated: peeled.has(name) }; });
  }
  const branches = heads.filter((h) => h.name.startsWith('hb/')).map((h) => ({ ...h, held: holds(project, h.sha, doomed) }));
  // The only content deleting the remote's folder could lose: a branch or tag of the person's own that this repository lacks.
  const lackedBranches = own ? heads.filter((h) => !h.name.startsWith('hb/') && !holds(project, h.sha, doomed)).map((h) => h.name) : [];
  // An annotated tag whose tag object git proves absent is lacked as an object, whatever its commit does; every other lacked tag,
  // a lightweight one, an annotated one whose commit is not held and a git error included, is lacked as a commit.
  const lacked = own ? tags.filter((t) => !holds(project, t.sha, doomed)).map((t) => ({ ...t, object: t.annotated && absent(project, t.sha) })) : [];
  const lackedTags = lacked.filter((t) => !t.object).map((t) => `tag ${t.name}`);
  const lackedObjects = lacked.filter((t) => t.object).map((t) => `annotated tag ${t.name}`);
  const lacking = [lackedBranches.length ? `${lackedBranches.join(', ')} outside hb/` : '', lackedTags.join(', ')].filter(Boolean);
  const stay = [
    lacking.length ? `the remote holds ${lacking.join(' and ')}, and this project's repository lacks ${lackedTags.length && lackedBranches.length + lackedTags.length > 1 ? 'those commits' : 'that commit'}` : '',
    lackedObjects.length ? `the remote holds ${lackedObjects.join(', ')}, and this project's repository lacks ${lackedObjects.length > 1 ? 'those tag objects' : 'that tag object'}` : '',
  ].filter(Boolean).join('; ');
  return {
    url, own, branches,
    reason: url === null ? 'the project has no origin remote'
      : own ? null
        : mine(url) ? `origin also has ${all.filter((u) => !mine(u)).join(', ')}, not only ${derived}, the folder hb init --local-remote makes for this project`
          : !isPath(url) ? `origin ${url} is a URL, not a folder`
            : `origin ${folder} is not ${derived}, the folder hb init --local-remote makes for this project`,
    folder: present ? folder : null,
    stay: stay || null,
  };
}

// Reads origin with git ls-remote and the project's own repository; changes nothing.
export function plan(project) {
  const local = localPlan(project);
  let origin;
  try { origin = readOrigin(project, doomedBranches(local)); } catch (e) { throw new Error(`${e.message}; nothing was changed (hb uninstall --remove-records removes the project's files without reading origin)`); }
  return { ...local, notes: pairsHere(project), counts: uninstallCounts(project), ...origin, size: origin.folder ? sizeOf(origin.folder) : null };
}

// DH-3175: why the notes stay, or undefined: hb cannot read a file they need, and the person learns what may be left.
const notesLeft = ({ problem }) => problem && `${problem}; hb leaves that file, and ${notesFile()} may still hold texts of this project's notes`;

// The local part of the plan: what --yes removes first, before it reaches origin.
function formatLocal({ worktrees: wts = [], localBranches = [], workspaces = [], listed = 0, notes = null }) {
  const kept = (i) => (i.keep ? `; kept: ${i.keep}` : '');
  return [
    ...(wts.length ? [`run worktrees of this repository under Archon's workspaces folder (git worktree remove, never forced):`,
      ...wts.map((w) => `  ${w.path} on ${w.branch ?? 'no branch'}, ${w.size}, ${w.changes ? 'uncommitted changes' : 'no uncommitted changes'}, ${commits(w.unique)}${kept(w)}`)] : ['run worktrees of this repository under Archon\'s workspaces folder: none']),
    ...(localBranches.length ? ['local hb/ branches:', ...localBranches.map((b) => `  ${b.name} ${b.sha.slice(0, 8)}, ${commits(b.unique)}${kept(b)}`)] : ['local hb/ branches: none']),
    ...(workspaces.length ? workspaces.map((w) => `Archon workspace folder: ${w.dir}, ${w.size}; ${w.stays ? `--yes skips workspace removal: ${w.stays}; the records sweep can still delete it if nested inside the project state folder` : '--yes removes it with its artifacts, logs and state'}`)
      : [`Archon workspace folder: none; no folder under ${path.join(archonHome(), 'workspaces')} links to this project, so no folder is removed`]),
    ...(notes && notesLeft(notes) ? [notesLeft(notes)] : notes && !notes.others.length ? [`the folder and the id of this project in ${notesFile()}; --yes removes them`] : notes ? [`notes between this project and others in ${notesFile()}; --yes removes the agreement and every note with each:`, ...notes.others.map((dir) => `  ${dir}`)] : []),
    ...(listed ? [`hb's list of projects ${projectsFile()} holds this project; --yes drops its entry last`] : []),
    '--yes first checks that no run of this project is running or paused, and refuses before it removes anything while one is',
  ];
}

export function format(p) {
  const lines = ['hb uninstall --all lists what it would remove; nothing is removed without --yes',
    `project: ${p.counts.files} files and ${p.counts.records} records (what hb uninstall --remove-records removes)`,
    ...formatLocal(p)];
  if (p.url === null) lines.push(`origin: ${p.reason}`);
  else {
    lines.push(`origin: ${p.url}${p.own ? ', the local remote hb init --local-remote made for this project' : ''}`,
      ...(p.branches.length ? p.branches.map((b) => `  ${b.name} ${b.sha.slice(0, 8)} ${b.held ? 'this project holds the commit' : 'this project lacks the commit'}`) : ['  no hb/ branch']));
    if (!p.own) {
      lines.push(`${p.reason}; hb deletes nothing there${p.branches.length ? ', and these commands delete its hb/ branches:' : ''}`,
        ...p.branches.map((b) => `  git push origin --delete ${shellArg(b.name)}`));
    } else if (p.stay) lines.push(`${p.branches.length ? '--yes deletes these branches, but ' : ''}the local remote's folder and the project's origin setting stay: ${p.stay}`);
    else lines.push(`--yes deletes ${p.branches.length ? 'these branches, then ' : ''}${p.folder ? `the local remote's folder ${p.folder} (${p.size}), then ` : ''}the project's origin setting`);
  }
  lines.push('stays: the backlog/ worktree and its local hb/backlog branch');
  return lines.join('\n');
}

// The registration Archon keeps of this project (its id and folder) and the engine that can remove it, read before the
// records step removes .harness/active.json, which is how hb finds the active release's Archon.
function registration(project) {
  try {
    const here = real(project);
    const { version } = activeRelease(project).tools.archon;
    return { engine: operatorCli(version) ? { bin: archonBin(project), home: engineHome(version) } : null,
      found: archonProjects(project).filter((a) => typeof a?.default_cwd === 'string' && real(a.default_cwd) === here) };
  } catch (e) { return { unavailable: e.message.split('\n')[0].trim() }; }
}

// The command that removes a registration, for the shell of this computer.
const removalCommand = ({ bin, home }, id) => (process.platform === 'win32'
  ? `$env:ARCHON_HOME=${quotePs(home)}; & ${quotePs(bin)} project remove --project ${quotePs(id)}`
  : `ARCHON_HOME=${shellArg(home)} ${shellArg(bin)} project remove --project ${shellArg(id)}`);

// What hb leaves, printed after a complete --yes: the registration, the folders other projects share, the person's own hooks.
function remainder(project, reg) {
  const web = 'open the Archon Web UI, find the project there and delete it';
  const shared = [...SHARED.map((name) => path.join(storeDir(), name)), path.join(archonBase(), ENGINE_DIR)].filter((dir) => exists(dir));
  return ['hb left in place:',
    ...(reg.unavailable ? [`  Archon's registration of this project: Archon cannot be run from here (${reg.unavailable}), so its list of projects was not read; if the Archon Web UI lists this project, ${web}`]
      : reg.found.length ? reg.found.map((a) => `  Archon's registration of this project: id ${a.id}, folder ${a.default_cwd}; to remove it, ${reg.engine ? `run: ${removalCommand(reg.engine, a.id)}` : web}`)
        : [`  Archon's registration of this project: Archon lists no project with the folder ${path.resolve(project)}; if the Archon Web UI lists it under another folder, delete it there`]),
    ...shared.map((dir) => `  ${dir}, ${sizeOf(dir)}: other projects on this machine may use it, so hb does not remove it`),
    '  your own hooks, such as the RTK hook in your Claude settings: hb never wrote them, so it does not touch them'];
}

// The refusal of --yes while runs hold this project: nothing has been removed.
function refuseRuns({ ids, unreadable }) {
  const why = [ids.length ? `run${ids.length === 1 ? '' : 's'} ${ids.join(', ')} ${ids.length === 1 ? 'is' : 'are'} running or paused` : null,
    unreadable ? `the runs in progress could not be read (${unreadable}), so it is not known whether a run works in this project` : null].filter(Boolean).join('; ');
  return new Error(`hb uninstall --all --yes refused, nothing was removed: ${why}. ${ids.length ? 'Wait for each to end (hb run --wait <run-id> --as <you>) or cancel it (hb run --cancel <run-id>), then run this command again' : 'Run this command again; hb doctor --all shows whether Archon answers'}`);
}

// What origin shows now that differs from what the step expects (its hb/ branches and its stay reason), one line each.
function differences(expected, now) {
  if (!now.own) return ["origin is no longer this project's local remote"];
  const short = (sha) => sha.slice(0, 8);
  const at = new Map(now.branches.map((b) => [b.name, b.sha]));
  const had = new Set(expected.branches.map((b) => b.name));
  return [
    ...expected.branches.map((b) => (!at.has(b.name) ? `${b.name} is gone` : at.get(b.name) !== b.sha ? `${b.name} moved ${short(b.sha)} -> ${short(at.get(b.name))}` : null)),
    ...now.branches.filter((b) => !had.has(b.name)).map((b) => `${b.name} is new`),
    now.stay === expected.stay ? null : now.stay ? `${expected.stay ? 'the reason the folder stays changed' : 'the folder now stays'}: ${now.stay}` : `the reason the folder stays is gone: ${expected.stay}`,
  ].filter(Boolean);
}

// Batches of the planned hb/ branches, in plan order, each deleted by one `git push --atomic origin` whose command line
// (git push --atomic origin, a --force-with-lease=refs/heads/<name>:<sha> per branch, --delete and the names, joined with
// spaces) stays within budget characters; a batch always takes at least one branch.
function batches(branches, budget) {
  const out = [];
  let size = 0;
  for (const b of branches) {
    const add = 1 + leaseArg(b).length + 1 + b.name.length;
    if (!out.length || size + add > budget) { out.push([]); size = 'git push --atomic origin --delete'.length; }
    out.at(-1).push(b);
    size += add;
  }
  return out;
}
const leaseArg = (b) => `--force-with-lease=refs/heads/${b.name}:${b.sha}`;

// Runs the steps in order; one that fails stops the run and names itself, and the later ones are left undone. A step whose
// work is already done has a skip reason (a function, when what it finds depends on the steps before it) and is not run.
// The local steps, the notes between projects and the dropping of the project's entry in hb's list of projects are steps only
// when the plan found something for them.
// Each origin step reads origin again with recheck(project) when it starts and stops if it differs from the plan (DH-939).
export function apply(project, p, { print = () => {}, list, recheck = readOrigin, budget = 24000 } = {}) {
  if (process.env.HB_READONLY) throw new Error('hb uninstall --all --yes cannot run inside a workflow run (HB_READONLY is set)');
  // Before anything is removed: a run holds its worktree and branches, and the origin steps below would take its branches and remote.
  const running = runsHolding(project, { list });
  if (running.ids.length || running.unreadable) throw refuseRuns(running);
  const reg = registration(project);
  const origin = p.url === null ? 'the project has no origin remote' : p.own ? null : "origin is not this project's local remote";
  const { worktrees: wts = [], localBranches = [], workspaces = [], listed = 0, notes = null } = p;
  const local = [];
  if (wts.length) {
    local.push({ name: 'remove the run worktrees', skip: wts.some((w) => !w.keep) ? null : 'every listed worktree is kept',
      run() {
        // git refuses a worktree with changes, a locked one and one it cannot delete; each is kept with git's reason.
        return wts.map((w) => {
          if (w.keep) return `kept worktree ${w.path}: ${w.keep}`;
          // Asked again: git's own refusal does not see an ignored file made since the listing.
          const media = exists(w.path) ? ignoredMedia(project, w.path).reason : null;
          if (media) return `kept worktree ${w.path}: ${media}`;
          const r = removeWorktree(project, w.path);
          return r.ok ? `removed worktree ${w.path}` : `kept worktree ${w.path}: ${refusal(r)}`;
        });
      } });
  }
  if (localBranches.length) {
    local.push({ name: 'delete the local hb/ branches', skip: null,
      run() {
        const held = new Map(worktrees(project).filter((w) => w.branch).map((w) => [w.branch, w.path]));
        return localBranches.map((b) => {
          const keep = b.keep === 'symbolic ref; not removed' ? b.keep : keepBranch(b.name, held);
          if (keep) return `kept branch ${b.name}: ${keep}`;
          const r = deleteDirect(project, b.name, b.sha);
          return r.ok ? `deleted local branch ${b.name}` : `kept branch ${b.name}: ${r.reason}`;
        });
      } });
  }
  if (workspaces.length) {
    // What is left under worktrees/ is read when this step runs, after the worktrees are gone; a workspace is removed only
    // while its source link still resolves to this project.
    const found = () => workspaceFolders(project).map((dir) => ({ dir, why: keepWorkspace(dir, project, new Set(worktrees(project).slice(1).map((w) => real(w.path)))) }));
    local.push({ name: "remove the project's Archon workspace folder", skip: () => { const f = found(); return f.some((w) => !w.why) ? null : f.length ? `${f[0].why}; the records sweep can still delete the workspace if nested inside the project state folder` : 'no workspace folder links to this project'; },
      run() {
        return found().map(({ dir, why }) => {
          if (why) return `skipped workspace removal for ${dir}: ${why}; the records sweep can still delete it if nested inside the project state folder`;
          unlockFolders(dir);
          fs.rmSync(dir, { recursive: true, force: true });
          if (exists(dir)) throw new Error(`${dir} is still present after removal`);
          return `deleted ${dir}`;
        });
      } });
  }
  // Reads origin again and stops the step, before it removes anything, when it differs from what the step expects.
  const unchanged = (expected) => {
    let now;
    try { now = recheck(project, doomedBranches(p)); } catch (e) { throw new Error(`origin could not be read again: ${e.why ?? e.message}; nothing more was removed in this step`); }
    const changed = differences(expected, now);
    if (changed.length) throw new Error(`origin changed since the list: ${changed.join('; ')}; nothing more was removed in this step`);
  };
  const steps = [
    ...local,
    { name: 'delete the hb/ branches on origin', skip: origin ?? (p.branches.length ? null : 'no hb/ branch is left on origin'),
      run() {
        unchanged(p);
        // A branch is deleted only while it is still at its planned commit; one that moved fails its push, and --atomic keeps the push's other branches.
        let done = 0;
        for (const batch of batches(p.branches, budget)) {
          const r = pushWorkflowRefs(project, routeGit, ['--atomic', ...batch.map(leaseArg), '--delete'], batch.map((b) => b.name));
          if (!r.ok) throw new Error(`${tail(r)}; deleted ${done} of ${p.branches.length} hb/ branches on origin; left: ${p.branches.slice(done).map((b) => b.name).join(', ')}`);
          done += batch.length;
        }
        return p.branches.map((b) => `deleted origin branch ${b.name}`);
      } },
    { name: "delete the local remote's folder", skip: origin ?? p.stay ?? (p.folder ? null : 'its folder is already gone'),
      run() {
        unchanged({ branches: [], stay: null });
        fs.rmSync(p.folder, { recursive: true, force: true });
        if (exists(p.folder)) throw new Error('still present after removal');
        return [`deleted ${p.folder}`];
      } },
    // Before the origin setting goes: it says for whom a request waits, and a run after a stop has to find it again.
    ...(notes ? [{ name: 'remove the notes between this project and others', skip: notesLeft(notes) ?? null,
      run() { const n = dropPairs(notes.own); return [`removed ${n ? `the agreement and every note with ${n} other project${n === 1 ? '' : 's'}` : 'the folder and the id of this project'} from ${notesFile()}`]; } }] : []),
    { name: "remove the project's origin setting", skip: origin ?? p.stay,
      run() {
        const r = git(project, 'remote', 'remove', 'origin');
        if (!r.ok) throw new Error(tail(r));
        return ["removed the project's origin remote"];
      } },
    { name: 'remove the project files and records', skip: null,
      run() {
        const res = uninstall(project, { removeRecords: true });
        return [`removed ${res.removed} files and the records ${res.records.removed.join(', ') || 'none'}${res.kept.length ? `; kept the edited ${res.kept.join(', ')}` : ''}`];
      } },
    // Last, matched by the path field: the entry's identity is the origin URL, which the steps above may have removed.
    ...(listed ? [{ name: "drop the project from hb's list of projects", skip: null,
      run() { const n = forgetProject(project); return [`dropped ${n} entr${n === 1 ? 'y' : 'ies'} for ${path.resolve(project)} from ${projectsFile()}`]; } }] : []),
  ];
  const result = { done: [], skipped: [], failed: null, undone: [] };
  for (const [i, step] of steps.entries()) {
    const skip = typeof step.skip === 'function' ? step.skip() : step.skip;
    if (skip) { result.skipped.push(step.name); print(`skipped ${step.name}: ${skip}`); continue; }
    try {
      for (const line of step.run()) print(line);
      result.done.push(step.name);
    } catch (e) {
      result.failed = { name: step.name, reason: e.message };
      result.undone = steps.slice(i + 1).map((s) => s.name);
      print(`failed ${step.name}: ${e.message}`);
      print(`not run: ${result.undone.join('; ')}`);
      break;
    }
  }
  if (!result.failed) for (const line of remainder(project, reg)) print(line);
  return result;
}
