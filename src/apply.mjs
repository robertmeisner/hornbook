import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { routeIntegration } from './app-worktrees.mjs';
import { targetBranch } from './release-target.mjs';
import { gone, installTools as installPinnedTools } from './archon.mjs';
import { buildRelease, releaseId } from './build.mjs';
import { planLines, projectPlan } from './diff.mjs';
import { ownCheckout, refuseShared, releaseFailure, saveReleaseFiles, sourceVersionRecords } from './source-release.mjs';
import { assertCheckoutFree, git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { CANNOT_LAND, ONE_CHECK } from '../components/backlog/lib/no-checks.mjs';
import { guardWorkflowWrite, originRoute, remoteRoles, resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { doctor as inspect } from './doctor.mjs';
import { initProject, newProjectLimitsLine } from './edit.mjs';
import { ensureIntegrationAllow, loadManifest } from './manifest.mjs';
import { lockName, manifestName, manifestPath, sharedWorkflowFile, showState, statePath, stateRel } from './names.mjs';
import { forcedLines, install, neverActivated, readActive, readLedger, printedArg, readRelease, releasePath, skipAdvice, syncLocal, verify } from './project.mjs';
import { exists, git, readJson, run, walk, writeJson } from './util.mjs';
import { startEnv } from './identity.mjs';
import { gitVersion } from './git-version.mjs';
import { engineHome } from './archon-home.mjs';
import { assertPlatform, enabledTools, hostPlatform, toolInstalled } from './tools.mjs';

export function adoptBacklog(dir) {
  const script = statePath(dir, 'bin/task.mjs');
  if (!exists(script)) return null;
  const res = spawnSync(process.execPath, [script, 'init', '--adopt', '--json'], { cwd: dir, encoding: 'utf8', ...startEnv(), windowsHide: true });
  return res.status === 0 ? JSON.parse(res.stdout) : { warning: `backlog checkout not set up: ${res.stderr.trim()}` };
}

// The lines hb sync ends with: a backlog refused by the route mismatch (DH-2224) is fixed in the primary checkout (DH-2235).
const syncRoute = 'move the primary checkout to the commit that sets the workflow route, such as the private integration branch, and run hb sync there';
export const syncNext = (backlog) => [backlog?.refused ? `next: ${syncRoute}` : 'next: hb doctor'];

function prefix(name) {
  const parts = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return (parts.length > 1 ? parts.slice(0, 4).map((p) => p[0]).join('') : (parts[0] ?? 'TASK').slice(0, 4)).toUpperCase();
}

// The state files a later apply or a fresh worktree reads, besides the release's own files in the ledger.
const setupState = (project) => ['.gitignore', 'active.json', 'ledger.json'].map((f) => stateRel(project, f));

// Repo-relative paths Git reports as changed against HEAD or the index, staged and unstaged, each untracked file
// under its own name, mapped to its two status letters. With -z Git never quotes a path, so spaces, metacharacters
// and leading dashes survive.
export function changedPaths(project) {
  const res = git(project, 'status', '--porcelain', '-z', '--untracked-files=all');
  if (!res.ok) return new Map();
  const parts = res.stdout.split('\0');
  const out = new Map();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    out.set(entry.slice(3), xy);
    // A rename or copy names its source in the next entry. A renamed source is gone, so it stages like a deletion.
    if (/^[RC]/.test(xy)) out.set(parts[++i], xy[0] === 'R' ? 'D ' : xy);
  }
  return out;
}

// The paths a ledger names, from a commit or the index; an absent or unreadable ledger names nothing.
function ledgerPaths(project, ref) {
  const res = showState((spec) => git(project, 'show', spec), ref, 'ledger.json');
  if (!res.ok) return [];
  try { return Object.keys(JSON.parse(res.stdout).files ?? {}); } catch { return []; }
}

// Activation-owned files a project's own ignore rules hide: `git status` never reports them, so a fresh worktree would
// lack them until they are force-added and committed too. Both sides are NUL-separated: without -z Git C-quotes a
// non-ASCII, quote or backslash path, and the quoted string is not a pathname Git accepts back.
function ignoredOwned(project, owned) {
  const rels = [...owned].filter((rel) => exists(path.join(project, rel)));
  if (!rels.length) return [];
  const res = run('git', ['check-ignore', '-z', '--stdin'], { cwd: project, allowFail: true, input: rels.map((rel) => `${rel}\0`).join('') });
  return res.status === 0 ? res.stdout.split('\0').filter(Boolean) : [];
}

// The active release payload is ignored by the state folder's .gitignore, so it is outstanding until force-added and committed.
function payloadChanged(project, rel, changed) {
  const tracked = new Set(git(project, 'ls-files', '-z', '--', `:(literal)${rel}`).stdout.split('\0').filter(Boolean));
  return walk(path.join(project, rel)).some((f) => !tracked.has(`${rel}/${f}`) || changed.has(`${rel}/${f}`));
}

// A literal pathspec, so a `*`, `?`, `[` or leading `:` in a project path never widens the staging command. The paths
// go into a file in the git folder (machine-local, never staged), one NUL-separated literal pathspec each, so the
// command stays short and stages exactly the listed set; hb apply --json lists them. Each command is a Git argument
// list hb runs without a shell, and its printed text for people. The release folder alone is forced by name, as before.
// Older release folders are taken out of the index, not off disk.
function stagingCommands(project, paths, ignored, release, older = [], version = gitVersion(), platform = process.platform) {
  const literal = (rel) => `:(literal)${rel}`;
  const gitArgs = [];
  // --pathspec-from-file came with Git 2.26; an older or unreadable Git gets the long commands with every path.
  const [major, minor] = String(version ?? '0.0').split('.').map(Number);
  if (major < 2 || (major === 2 && minor < 26)) {
    const forced = [...ignored, ...(release ? [release] : [])];
    if (paths.length) gitArgs.push(['add', '-A', '--', ...paths.map(literal)]);
    if (forced.length) gitArgs.push(['add', '-f', '--', ...forced.map(literal)]);
    if (older.length) gitArgs.push(['rm', '-r', '--cached', '--', ...older.map(literal)]);
  } else {
    const gitDir = git(project, 'rev-parse', '--absolute-git-dir').stdout.trim();
    const fromFile = (command, list, name) => {
      const file = path.join(gitDir, name);
      fs.writeFileSync(file, list.map(literal).join('\0'));
      return [...command, `--pathspec-from-file=${file}`, '--pathspec-file-nul'];
    };
    if (paths.length) gitArgs.push(fromFile(['add', '-A'], paths, 'hb-setup-paths'));
    if (ignored.length) gitArgs.push(fromFile(['add', '-f'], [...ignored, ...(release ? [release] : [])], 'hb-setup-paths-forced'));
    else if (release) gitArgs.push(['add', '-f', '--', literal(release)]);
    if (older.length) gitArgs.push(fromFile(['rm', '-r', '--cached'], older, 'hb-setup-removals'));
  }
  // An option's value is quoted on its own, so `--pathspec-from-file=` reads as before.
  const print = (arg) => { const [, option, value] = /^(--[a-z-]+=)(.*)$/s.exec(arg) ?? [null, '', arg]; return option + printedArg(value, platform); };
  return { commands: gitArgs.map((args) => ['git', ...args.map(print)].join(' ')), gitArgs };
}

// The release folders Git still tracks under the state folder's releases/, the active one aside: a payload is generated
// (the state folder's .gitignore says so), and only the active one has to be in Git for a run cut from it. Removing one
// from the index keeps its files on disk, so a rollback still finds it (docs/guide/updating.md has the restore command).
function olderReleases(project, active) {
  const dir = stateRel(project, 'releases');
  const res = git(project, 'ls-files', '-z', '--', `:(literal)${dir}`);
  if (!res.ok) return [];
  const depth = dir.split('/').length + 1;
  const folders = new Set();
  for (const rel of res.stdout.split('\0')) {
    const parts = rel.split('/');
    if (parts.length > depth) folders.add(parts.slice(0, depth).join('/'));
  }
  folders.delete(active ? stateRel(project, `releases/${active}`) : '');
  return [...folders].sort();
}

// What a fresh worktree needs from this checkout: the release's files, the state apply writes, the active release
// payload, and the removals an earlier activation made. HEAD and index ledgers still name a removal after a no-op.
// `platform` and `version` choose the printed quoting and the Git 2.26 split; they default to this machine's.
export function applySetup(project, { platform = process.platform, version = gitVersion() } = {}) {
  const id = readActive(project).release;
  const owned = new Set(Object.keys(readLedger(project).files ?? {}));
  const changed = changedPaths(project);
  const ignored = new Set(ignoredOwned(project, [...owned, ...setupState(project)]));
  // A source checkout's own upgrade prepares these version records (prepareSource), so the setup stages them too (DH-1224).
  const records = ownCheckout(project) ? sourceVersionRecords : [];
  const paths = new Set([...owned, manifestName(project), lockName(project), ...setupState(project), ...records].filter((rel) => changed.has(rel)));
  for (const rel of ignored) paths.add(rel);
  const removals = new Set();
  for (const rel of [...ledgerPaths(project, 'HEAD'), ...ledgerPaths(project, ':0')]) {
    if (owned.has(rel) || exists(path.join(project, rel)) || !changed.has(rel)) continue;
    paths.add(rel);
    removals.add(rel);
  }
  const payload = id && stateRel(project, `releases/${id}`);
  const release = payload && exists(path.join(project, payload)) && payloadChanged(project, payload, changed) ? payload : null;
  const older = olderReleases(project, id);
  const branch = git(project, 'symbolic-ref', '--quiet', '--short', 'HEAD');
  const sorted = [...paths].sort();
  // Owned files Git does not track yet, the project's ignored ones too: `git add -u` leaves them out of a commit.
  const indexed = new Set(git(project, 'ls-files', '-z').stdout.split('\0'));
  const untracked = [...owned].filter((rel) => exists(path.join(project, rel)) && !indexed.has(rel)).sort();
  // A removal already staged has nothing left to add, and Git refuses an explicit path that matches no file. An ignored
  // path needs -f, so the plain command never names it.
  const addable = sorted.filter((rel) => !ignored.has(rel) && !(removals.has(rel) && changed.get(rel) === 'D '));
  return {
    branch: branch.ok ? branch.stdout.trim() : null,
    detached: !branch.ok,
    paths: sorted,
    removals: [...removals].sort(),
    ignored: [...ignored].sort(),
    untracked,
    release,
    olderReleases: older,
    ...stagingCommands(project, addable, [...ignored].sort(), release, older, version, platform),
  };
}

// Runs the setup's staging commands with Git directly, never through a shell (DH-2225), in the order hb release runs
// them, stopping at the first failure. It never throws: an activated upgrade keeps its release when a command fails and
// names the printed command that did.
export function stageSetup(project, setup = applySetup(project)) {
  const commands = setup.commands ?? [];
  const ran = [];
  for (const [i, args] of (setup.gitArgs ?? []).entries()) {
    const command = commands[i];
    const res = run('git', args, { cwd: project, allowFail: true });
    ran.push(command);
    if (!res.ok) {
      const error = (res.stderr || res.stdout || res.error?.message || `exited ${res.status}`).trim().split('\n').slice(-5).join('\n');
      return { ok: false, commands: ran, failed: { command, error } };
    }
  }
  return { ok: true, commands: ran };
}

// Whether this apply would create the backlog ledger: origin has no hb/backlog and the harness has a backlog. Origin is
// asked, never a local remote-tracking ref, which can be stale (the branch deleted on origin, origin re-pointed).
// Without an origin, or offline, it does not say so: apply refuses for the missing origin, or the backlog init fails;
// either way task init gets no fallback name, so it never creates the ledger under anyone else's.
// On a private workflow route the ledger is looked for on the route, never on origin (DH-1076).
function createsLedger(project, route = originRoute) {
  const listed = route.key ? route.run(routeGit, project, ['ls-remote', '--exit-code'], ['refs/heads/hb/backlog']) : git(project, 'ls-remote', '--exit-code', 'origin', 'refs/heads/hb/backlog');
  if (listed.status !== 2) return false;
  try { return !exists(manifestPath(project)) || Boolean(loadManifest(project).components?.backlog); } catch { return true; }
}

// One message for a manifest with no checks: what is missing, the way on, and the monorepo's own case.
function noChecks(project) {
  let workspaces = false;
  try { workspaces = Boolean(readJson(path.join(project, 'package.json'), {}).workspaces); } catch { /* an unreadable package.json is no workspace */ }
  return `no checks were found at the project root, and ${CANNOT_LAND}: add a check to "checks" in ${manifestName(project)} (${ONE_CHECK}), for example "checks": { "test": "<command>" }, then run hb apply again. Only a project that is judged elsewhere writes "checks": "none" (guide: Checks judged outside the harness)${workspaces ? '. This project has a workspaces field in package.json: hb does not detect the checks of workspace packages, so write the root command that runs them yourself' : ''}`;
}

// The checks of a release; none where it has none or its copy is not readable here.
const releaseChecks = (project, id) => { try { return readJson(sharedWorkflowFile(releasePath(project, id), 'checks.json'), {}); } catch { return {}; } };

// The checks this apply brought or changed, as [name, command], and the scripts any check names that Git neither holds nor
// ignores (DH-2874): those stay named until they are saved. Only a word with a script's ending is named, never a settings or a secret file.
const SCRIPT = /\.(?:[cm]?[jt]s|sh|bash|py|rb|pl|php|ps1|cmd|bat|lua|r)$/i;
function checksToTry(project, before, after) {
  const changed = Object.entries(after).filter(([name, command]) => before[name] !== command);
  const files = changedPaths(project);
  const words = Object.values(after).flatMap((command) => command.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []).map((w) => path.posix.normalize(w.replace(/^["']|["']$/g, '').replaceAll('\\', '/')));
  return { changed, scripts: [...new Set(words)].filter((w) => SCRIPT.test(w) && files.get(w) === '??') };
}

// The check's runner is missing here, without running the project's test (DH-1050): a python module import, a
// package.json test script, or an npx tool name. A command it cannot judge yields null; so does a present runner.
function missingRunner(project, command) {
  const words = command.trim().split(/\s+/);
  if ((words[0] === 'python' || words[0] === 'python3') && words[1] === '-m' && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(words[2] ?? '')) {
    const module = words[2];
    const res = spawnSync(words[0], ['-c', `import ${module}`], { cwd: project, stdio: 'ignore', windowsHide: true });
    if (res.status === 0) return null;
    return res.error?.code === 'ENOENT'
      ? { what: `${words[0]} is not installed`, fix: `install Python 3, or change checks in ${manifestName(project)}` }
      : { what: `the Python module ${module} is not importable`, fix: `install it with ${words[0]} -m pip install ${module}` };
  }
  if (command.trim() === 'npm test' || command.trim() === 'npm run test') {
    let scripts;
    try { scripts = readJson(path.join(project, 'package.json'), {}).scripts; } catch { scripts = null; }
    if (typeof scripts?.test === 'string' && scripts.test.trim()) return null;
    return { what: 'package.json declares no "test" script', fix: 'add one to package.json, for example "scripts": { "test": "<your test command>" }' };
  }
  if (words.length === 2 && words[0] === 'npx' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(words[1])) {
    const tool = words[1];
    if (exists(path.join(project, 'node_modules/.bin', tool)) || run(process.platform === 'win32' ? 'where' : 'which', [tool], { allowFail: true }).ok) return null;
    return { what: `the tool ${tool} is not in node_modules/.bin or on PATH`, fix: `install it with npm install --save-dev ${tool} (or npm install -g ${tool})` };
  }
  return null;
}

// Before activation: every check whose runner can be judged must be runnable here, and the refusal names the check,
// the command, the missing part and the fix. A pipeline, a script path or a scoped tool name is left alone.
function proveChecks(project, checks) {
  for (const [name, command] of Object.entries(checks)) {
    const missing = missingRunner(project, command);
    if (missing) throw new Error(`apply refused before activation: check "${name}" cannot run here: ${command}; ${missing.what}. Fix: ${missing.fix}, or change checks.${name} in ${manifestName(project)}, then run hb apply again`);
  }
}

export async function applyProject(project, options = {}) {
  refuseShared(project, 'apply', [...(options.force ? ['--force'] : []), ...(options.actor ? ['--as', options.actor] : [])]);
  const own = ownCheckout(project);
  if (!own) return applyPrepared(project, options);
  const saved = saveReleaseFiles(project, true);
  let switched = false, switchedId = null;
  try {
    return await applyPrepared(project, { ...options, onSwitch: (id) => { switched = true; switchedId = id; } });
  } catch (err) {
    releaseFailure(project, saved, switched, switchedId, err);
  }
}

// The backlog init apply runs after activation; it throws with the init's message when the init fails.
function initTaskBacklog(project, { script, prefix: initial, name }) {
  const res = spawnSync(process.execPath, [script, 'init', '--initial-prefix', initial, ...(name ? ['--as', name] : []), '--json'], { cwd: project, encoding: 'utf8', ...startEnv(), windowsHide: true });
  if (res.status !== 0) throw new Error(res.stderr.trim());
  return JSON.parse(res.stdout);
}

// In a linked worktree, the other worktree that already holds the route's ledger branch, or null (DH-2403): git refuses
// a second checkout of it, and the task commands read the ledger through its refs. Paths compare as real paths, so a
// project reached through a symlink never skips its own init.
function ledgerHeldElsewhere(project, route) {
  const res = git(project, 'worktree', 'list', '--porcelain');
  if (!res.ok) return null;
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const trees = res.stdout.split(/\n\n+/).map((block) => ({
    dir: /^worktree (.+)$/m.exec(block)?.[1],
    branch: /^branch (.+)$/m.exec(block)?.[1],
  })).filter((t) => t.dir);
  // The first entry is the main worktree: in it the init runs as before.
  if (!trees.length || real(trees[0].dir) === real(project)) return null;
  const own = real(path.join(project, 'backlog'));
  return trees.find((t) => t.branch === `refs/heads/${route.branch}` && real(t.dir) !== own)?.dir ?? null;
}

async function applyPrepared(project, { force, actor, ignoreUnreadableRuns, installTools = installPinnedTools, doctor = inspect, initBacklog = initTaskBacklog, platform = hostPlatform(), onSwitch } = {}) {
  // An empty name would reach the ledger's first commit; an agent's write is never put on a person's name instead.
  if ((actor ?? process.env.HB_ACTOR) === '') throw new Error('apply refused, nothing written: the actor is empty (HB_ACTOR is set to nothing); give --as <host>:<name> or unset HB_ACTOR');
  // The ledger's first commit carries a name; without one it would be a person's (the OS user's), so it is asked for,
  // before any write: before hb init's manifest here, else after the manifest's own checks below.
  const unnamed = (actor ?? process.env.HB_ACTOR) == null;
  const noName = () => new Error("apply refused, nothing written: this apply creates the project's backlog ledger, and its first commit needs your name: give --as <host>:<name> (an agent its own name, such as claude:coordinator; a person at a terminal human:<their name>), or set HB_ACTOR");
  // DH-704: a backlog/ folder that is not the ledger checkout is refused before anything is written.
  const foreignBacklog = (route = originRoute) => {
    try { assertCheckoutFree(project, route); }
    catch (err) { throw new Error(`${err.message}; move it aside (mv backlog <scratch>/backlog-aside), run hb apply again, then hb task migrate to bring its tasks over`); }
  };
  // Without a manifest both refusals come before hb init writes one (it extends hb:default, which has a backlog), the
  // folder first, as below.
  if (!exists(manifestPath(project))) {
    foreignBacklog();
    if (unnamed && createsLedger(project)) throw noName();
  }
  if (!exists(manifestPath(project))) {
    const created = initProject(project, { platform, as: actor ?? process.env.HB_ACTOR });
    if (created.lfsNote) console.error(created.lfsNote);
    if (created.manifest === 'created') console.error(newProjectLimitsLine(project));
  }
  const workTree = git(project, 'rev-parse', '--is-inside-work-tree');
  if (!workTree.ok || workTree.stdout.trim() !== 'true') throw new Error('not a git work tree; run git init, then hb init --local-remote');
  if (!git(project, 'remote', 'get-url', 'origin').ok) throw new Error('no origin remote; run hb init --local-remote or git remote add origin');
  const manifest = loadManifest(project);
  // `checks: none` is the project's declaration that no internal check runs; an empty map with no declaration stays refused.
  if (manifest.checks !== 'none' && !Object.keys(manifest.checks ?? {}).length) throw new Error(noChecks(project));
  // Before any build or activation: a check whose runner is not installed here is refused with its fix (DH-1050).
  if (manifest.checks !== 'none') proveChecks(project, manifest.checks);
  // A private route is validated before anything is built: an ambiguous or unavailable remote refuses here (DH-1076).
  const config = workflowConfig(project, routeGit);
  const route = resolveWorkflowRoute(project, config, routeGit);
  // The backlog init after activation refuses this folder; refuse it now, before anything is written, against the
  // route the manifest selects, so a private route's own ledger checkout passes (DH-2223).
  if (Object.values(manifest.components ?? {}).some((c) => c.kind === 'backlog' && c.enabled !== false)) foreignBacklog(route);
  // The apply that creates the ledger also records the roles of the first setup (below), under the name it was given.
  const creating = createsLedger(project, route);
  if (creating) guardWorkflowWrite(config);
  if (unnamed && creating) throw noName();
  // --force replaces harness files edited after activation (docs/guide.md, "drift modified"); without it apply refuses.
  const modified = verify(project).filter((p) => p.startsWith('modified:'));
  if (modified.length && !force) throw new Error(`apply refused, nothing written:\n  ${modified.join('\n  ')}\n  hb apply --force replaces them with the release's copies`);
  const id = releaseId(manifest);
  const leftovers = [statePath(project, 'build', id), statePath(project, 'releases', id)];
  let replaced = null;
  if (!ownCheckout(project) && leftovers.some((dir) => exists(dir)) && neverActivated(project, id)) {
    for (const dir of leftovers) fs.rmSync(dir, { recursive: true, force: true });
    replaced = id;
  }
  const built = await buildRelease(project);
  // The built release names the tools it pins, disabled ones too, and the platform check counts them all: refused before activation.
  assertPlatform(readJson(path.join(built.dir, 'release.json')).tools ?? {}, platform);
  const plan = projectPlan(project, built.dir);
  let before = {};
  try { before = releaseChecks(project, readActive(project).release); } catch { /* no release was active yet */ }
  const activation = install(project, built.dir, { force, ignoreUnreadableRuns, onSwitch });
  const release = readRelease(project, readActive(project).release).release;
  const checks = checksToTry(project, before, releaseChecks(project, readActive(project).release));
  const state = statePath(project, 'providers.json');
  const uiFile = statePath(project, 'ui.json');
  let ui = readJson(uiFile, null);
  if (ui && gone(ui.pid)) { fs.rmSync(uiFile); ui = null; }
  const record = readJson(state, { registered: [] });
  // Provider restart advice names the affected engine home (DH-1152): a console for the other home keeps its own list.
  const home = engineHome(release.tools?.archon?.version);
  const sameHome = (console) => !console?.home || console.home === home;
  let restart = record.pending && ui && record.pending.pid === ui.pid && sameHome(ui) ? ui : null;
  const added = [];
  // A recorded live console is named; with none recorded, a server hb did not start (archon serve, a service, another project's) may still hold the old list.
  const warning = () => restart ? `Restart hb ui server pid ${restart.pid} on port ${restart.port} to load newly registered providers in ${home}.`
    : added.length ? `Restart any running Archon UI server (hb ui, archon serve or a service) for ${home} to load newly registered providers (${added.join(', ')}): it keeps the list it loaded at start.` : null;
  const onProvider = (provider) => {
    if (record.registered.includes(provider)) return;
    record.registered.push(provider);
    added.push(provider);
    if (ui) { record.pending = ui; restart = ui; }
    writeJson(state, record);
  };
  const missingTools = enabledTools(release).some(([name, tool]) => !toolInstalled(name, tool));
  const localFile = statePath(project, 'local.json');
  const previousLocal = exists(localFile) ? fs.readFileSync(localFile, 'utf8') : null;
  const hadBacklog = exists(path.join(project, 'backlog/.git'));
  const registeredBefore = record.registered.length;
  let tools;
  try { tools = await installTools(project, { onProvider }); }
  catch (err) {
    if (warning()) console.error(warning());
    // The release is active, so the next apply no longer sees these checks as new.
    for (const line of checkLines(checks)) console.error(line);
    // The same error goes on: a failed download names only hb tools, which an agent session may not run yet (DH-2703).
    const as = actor ?? process.env.HB_ACTOR;
    err.message += `; once that cause is gone, running hb apply${as ? ` --as ${as}` : ''} again is enough to finish the setup (hb tools is refused to an agent session before hb start)`;
    throw err;
  }
  const local = syncLocal(project);
  const script = statePath(project, 'bin/task.mjs');
  let backlog = null;
  const held = exists(script) ? ledgerHeldElsewhere(project, route) : null;
  if (held) backlog = { skipped: `backlog init skipped: the ledger branch ${route.branch} is checked out at ${held}`, checkout: held };
  else if (exists(script)) {
    // No fallback name: an existing ledger needs none, and a ledger task init creates refuses an unnamed first commit.
    try { backlog = await initBacklog(project, { script, prefix: prefix(manifest.name ?? ''), name: actor ?? process.env.HB_ACTOR }); }
    catch (err) {
      // The release is already active: the setup below is still computed and printed, and the command fails after it.
      backlog = { error: `backlog init failed: ${err.message.replace(/\s*\n\s*/g, ' ')}; ${readActive(project).release} is active and the setup files listed above are left to save` };
    }
  }
  const roles = creating && backlog && !backlog.error && !backlog.skipped ? firstRoles(project, script, actor ?? process.env.HB_ACTOR) : null;
  const report = doctor(project);
  const { manual, nextSteps, nextStepsNote } = report;
  // The doctor's claude-trust detection, with the exact command: hb apply prints it when Claude Code's plugin list for
  // the folder in force can be read and lacks hb-core, and prints nothing when it is listed or unreadable (DH-1050).
  const claudeTrust = report.claudeTrust ?? null;
  const restartWarning = warning();
  if (record.pending) { delete record.pending; writeJson(state, record); }
  // After activation: record the actor's integration entry before the setup list, so the manifest is listed to save.
  const allow = ensureIntegrationAllow(project, actor ?? process.env.HB_ACTOR, { command: 'hb apply', branch: routeIntegration(project, route) });
  const noop = Boolean(activation.noop && allow.status !== 'written' && !missingTools && registeredBefore === record.registered.length && previousLocal === fs.readFileSync(localFile, 'utf8') && (hadBacklog || Boolean(held) || !exists(script)));
  const setup = applySetup(project);
  const integration = creating ? backlog?.integration ?? null : null;
  const destination = setupRoute(project, setup, { config, route, integration });
  const privatePush = destination?.key ? { alias: destination.alias, branch: setup.target } : null;
  return { ...activation, noop, replaced, ...(plan && { plan }), remotes: remoteRoles(route), ...(privatePush && { privatePush }), tools, providers: release.archon?.providers ?? (release.archon?.provider ? [release.archon.provider] : []), local, backlog, integration, roles, restartWarning, claudeTrust, manual, nextSteps, nextStepsNote, integrationAllow: allow.line, checks, setup };
}

// The roles of the first setup, recorded by the apply that created the ledger, under the name it was given. By default
// the agent that sets the harness up is the coordinator and the product owner, and a person is the owner: an agent
// records itself and pool:agents as implementer, and the owner stays for the person to name. A person who sets the
// harness up is product owner and owner, and names the coordinator. Returns { recorded, lines } for the output.
function firstRoles(project, script, name) {
  const person = /^human:\S+$/.test(name);
  const values = person ? { po: name, owner: name, implementer: 'pool:agents' } : { coordinator: name, po: name, implementer: 'pool:agents' };
  const args = ['role-default', ...Object.entries(values).map(([r, v]) => `${r}=${v}`), ...(person ? ['--channel', `hb apply --as ${name}: this person set the harness up`] : []), '--as', name, '--json'];
  const res = spawnSync(process.execPath, [script, ...args], { cwd: project, encoding: 'utf8', ...startEnv(), windowsHide: true });
  if (res.status !== 0) return { recorded: null, lines: [`Roles: not recorded (${res.stderr.trim().split('\n')[0]}); hb start --as ${name} shows how to record them`] };
  const change = 'a person changes any role with one command: hb task role-default po=<value> coordinator=<value> --channel "<their words and where>" --as human:<name>';
  return { recorded: values, lines: person
    ? [`Roles for new tasks: product owner and owner ${name}, implementer pool:agents; name the coordinator: hb task role-default coordinator=<host>:<name> --as ${name}.`, `Then ${change}.`]
    : [`Roles for new tasks: coordinator and product owner ${name}, implementer pool:agents. The owner is a person, still to be named: ask "Under what name do you accept the work?" and record the answer: hb task role-default owner=human:<name> --channel "<their words and where>" --as ${name}.`, `Then ${change}.`] };
}

// The primary checkout's route can still be readable when the manifest forbids writes.
export function setupRoute(project, setup, { config = workflowConfig(project, routeGit), route, integration } = {}) {
  if (config.manifestError) {
    setup.target = null;
    setup.routeError = config.routeMismatch
      ? `Keep the setup local. The workflow routes disagree. To resolve this, ${syncRoute}.`
      : 'Keep the setup local. Correct the workflow route in the project manifest and verify it with hb doctor.';
    return null;
  }
  route ??= resolveWorkflowRoute(project, config, routeGit);
  setup.target = integration ?? targetBranch(project, route);
  return route;
}

// What hb rollback and hb activate end with (DH-2853): the setup files to save, their Git commands and delivery advice.
// They name no hb apply for the full list, because it would activate the release the person has just left.
export function switchSetupLines(project) {
  if (!git(project, 'rev-parse', '--git-dir').ok) return [];
  const setup = applySetup(project);
  const route = setupRoute(project, setup);
  return [...setupLines(setup, 'git status lists them once they are staged'), ...applyNext({ setup, privatePush: route?.key && { alias: route.alias, branch: setup.target } })];
}

export function setupLines(setup, listedBy = 'hb apply --json lists them') {
  const where = setup.detached ? 'detached HEAD' : `branch ${setup.branch}`;
  const older = setup.olderReleases ?? [];
  if (!setup.paths.length && !setup.release && !older.length) return [`Setup files to save (${where}): none.`];
  // The counts here; every path, which can run to hundreds, where `listedBy` says.
  const removals = setup.removals.length ? `, ${setup.removals.length} of them removals` : '';
  const ignored = setup.ignored?.length ? `, ${setup.ignored.length} the project's .gitignore hides (forced)` : '';
  const release = setup.release ? `, and the release folder ${setup.release} (forced)` : '';
  const past = older.length ? `, and ${older.length} older release folder(s) to remove from Git (their files stay on disk)` : '';
  const names = setup.untracked ?? [];
  const first = `Setup files to save (${where}): ${setup.paths.length} path(s)${removals}${ignored}${release}${past}; ${listedBy}.`;
  const staged = setup.staged;
  if (staged?.ok) {
    return [first, `The setup is staged: ${setup.paths.length} path(s), ${names.length} release file(s) new to Git; a plain \`git commit\` now includes it.`];
  }
  const lines = [
    `${first} Stage them with:`,
    ...setup.commands.map((command) => `  ${command}`),
    ...(names.length ? [`New files Git does not track yet (${names.length}): ${names.slice(0, 10).join(', ')}${names.length > 10 ? ` and ${names.length - 10} more` : ''}; \`git add -u\` alone leaves them out.`] : []),
  ];
  if (staged) lines.push(`Staging failed: ${staged.failed.command} (${staged.failed.error}); run the commands above by hand.`);
  return lines;
}

const printSetup = (setup) => { for (const line of setupLines(setup)) console.log(line); };

const checkLines = (checks) => [
  ...(checks?.changed.length ? [`next: run ${checks.changed.length === 1 ? 'the new or changed check' : 'the new or changed checks'} once now, on the project as it is, and repair what fails: old texts and code often have faults already, and a red check stops every landing: ${checks.changed.map(([name, command]) => `${name}: ${command}`).join('; ')}`] : []),
  ...(checks?.scripts ?? []).map((file) => `next: Git does not hold the check script ${printedArg(file)} yet, so a run would not find it: git add -- ${printedArg(file)}, then git commit -m "Add the check script" -- ${printedArg(file)}, and include it in the reviewed setup`),
];

const publication = 'hb and agents never push to origin: only the owner publishes there, by hand (guide: A private workflow remote)';

// Return guidance in place of a direct push. Keep shell-sensitive names as data in both Bash and PowerShell.
export function setupTransfer({ branch, target }, alias, pending) {
  const save = !branch ? 'preserve the setup on a named branch first'
    : pending ? `commit only the reviewed setup on ${branch}` : `compare the setup on ${branch} with integration`;
  const privacy = alias === 'origin' ? '' : `. Use only the private route ${alias} for setup. ${publication}`;
  const destination = target ? `${alias}/${target}` : alias;
  let step;
  if (!branch || !target) step = `Ask the coordinator to verify the integration branch on ${destination} with hb task list and hb brief before pushing`;
  else if (branch !== target) step = `Have an authorized maintainer bring only the missing setup changes to ${destination} through review, leaving unrelated commits behind`;
  else if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(branch)) step = `If authorized, deliver only the reviewed setup to ${destination}`;
  else return null;
  return `${save}. ${step}${privacy}. Refresh the workflow refs and confirm the default task release`;
}

function setupNext({ setup, privatePush }) {
  if (setup?.routeError) return [`next: ${setup.routeError}`];
  const pending = Boolean(setup?.commands?.length || setup?.paths?.length);
  const target = privatePush ? privatePush.branch : setup?.target;
  if (!pending && (!target || target === setup.branch)) return [];
  const transfer = setupTransfer({ branch: setup.branch, target }, privatePush?.alias ?? 'origin', pending);
  if (transfer) return [`next: ${transfer}`];
  return [privatePush
    ? `next: commit the setup and push it to the private route only: git push ${privatePush.alias} ${target}; ${publication}`
    : `next: commit only the reviewed setup on ${target} and, if authorized, run git push origin ${target}`];
}

export const applyNext = (result) => [
  ...checkLines(result.checks),
  ...(result.setup?.commands?.length ? ['next: save the setup: run the commands listed under "Setup files to save", in order'] : []),
  ...setupNext(result),
  'next: hb doctor',
];

export function printApply(result) {
  if (result.replaced) console.log(`Replaced never-activated ${result.replaced}.`);
  for (const line of planLines(result.plan)) console.log(line);
  console.log(result.noop ? 'Nothing added or changed.' : `Activated ${result.id}.`);
  for (const line of forcedLines(result.forced)) console.log(line);
  for (const line of result.roles?.lines ?? []) console.log(line);
  if (!result.noop) {
    console.log(`Tools: ${Object.keys(result.tools).join(', ') || 'none'}`);
    console.log(`Providers: ${result.providers.join(', ') || 'none'}`);
    if (result.backlog && !result.backlog.skipped && !result.backlog.error) console.log(`Backlog: ${result.backlog.ledger}`);
  }
  if (result.backlog?.skipped) console.log(`Backlog: ${result.backlog.skipped}.`);
  if (result.remotes?.length > 1) console.log(`Remotes: ${result.remotes.map((r) => `${r.alias}: ${r.role}`).join('; ')}`);
  if (result.integration) console.log(`Integration branch recorded: ${result.integration}; change it with hb task set integration <branch> --as <owner> (agents add --channel)`);
  if (result.integrationAllow) console.log(result.integrationAllow);
  if (result.restartWarning) console.log(result.restartWarning);
  if (result.claudeTrust) console.log(result.claudeTrust);
  if (result.manual?.length) console.log('Manual steps:');
  for (const step of result.manual ?? []) console.log(`  ${step}`);
  const skipped = result.local?.skipped ?? [];
  if (skipped.length) console.log('Skipped machine-local entries:');
  for (const skip of skipped) {
    console.log(`  ${skip}`);
    const advice = skipAdvice(skip);
    if (advice) console.log(`    ${advice}`);
  }
  printSetup(result.setup);
}
