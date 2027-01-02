import fs from 'node:fs';
import path from 'node:path';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { originRoute, projectBranch, pushWorkflowRefs, resolveWorkflowRoute, sameDirectory, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { codexAccount } from './agent-pool-continue.mjs';
import { agentAuth } from './doctor.mjs';
import { builderRoot } from './identity.mjs';
import { modelClassOf } from './model-classes.mjs';
import { readModelSet } from './models.mjs';
import { assertStoreSeparate, baseManifestPath, manifestName, manifestPath, statePath } from './names.mjs';
import { readProjectManifest, writeProjectManifest } from './manifest.mjs';
import { readActive, releasePath, workflowSkillRoute } from './project.mjs';
import { checkSourceUrl } from './resolve.mjs';
import { builderTools, assertPlatform, hostPlatform, supportedPlatforms } from './tools.mjs';
import { exists, git, readJson, run, storeDir, userHome, writeJson, sha256 } from './util.mjs';

const MANAGER_COMMANDS = { npm: 'npm run', pnpm: 'pnpm', yarn: 'yarn', bun: 'bun run' };
const LOCKFILE_MANAGERS = [
  ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'],
];

// Corepack's packageManager field decides; otherwise the first lockfile in a fixed order; otherwise npm.
function detectManager(dir, pkg) {
  const declared = String(pkg?.packageManager ?? '').split('@')[0];
  if (Object.hasOwn(MANAGER_COMMANDS, declared)) return declared;
  return LOCKFILE_MANAGERS.find(([file]) => exists(path.join(dir, file)))?.[1] ?? 'npm';
}

function detectChecks(dir) {
  const checks = {};
  let packageManager = null;
  const pkg = path.join(dir, 'package.json');
  if (exists(pkg)) {
    const manifest = readJson(pkg);
    const manager = detectManager(dir, manifest);
    const scripts = manifest.scripts ?? {};
    for (const s of ['lint', 'typecheck', 'test']) {
      if (!scripts[s]) continue;
      checks[s] = `${MANAGER_COMMANDS[manager]} ${s}`;
      packageManager = manager;
    }
  }
  if (exists(path.join(dir, 'pyproject.toml'))) checks.test ??= 'python -m pytest -q';
  if (exists(path.join(dir, 'Cargo.toml'))) checks.test ??= 'cargo test --quiet';
  if (exists(path.join(dir, 'go.mod'))) checks.test ??= 'go test ./...';
  return { checks, packageManager };
}

function noteFor({ checks, packageManager }, manifest) {
  if (!Object.keys(checks).length) return null;
  return packageManager
    ? `checks were derived with ${packageManager}; review them in ${manifest} before hb apply`
    : `checks were derived; review them in ${manifest} before hb apply`;
}

// The one folder hb init --local-remote makes for a project; hb uninstall --all (DH-886) deletes an origin only when it is exactly this.
export const localRemotePath = (dir) => path.join(storeDir(), 'remotes', `${path.basename(dir)}-${sha256(path.resolve(dir)).slice(0, 8)}.git`);

export function localPushRepository(dir, url) {
  // Git's file transport uses the decoded path and ignores the URL's host.
  const file = /^file:\/\/[^/]*(\/.*)$/s.exec(url);
  if (file) {
    url = decodeURIComponent(file[1]);
    if (process.platform === 'win32') url = url.replace(/^\/(?=[a-z]:\/)/i, '');
  } else if (!url || (!path.isAbsolute(url) && /^[^/]*:/.test(url))) {
    return null;
  }
  if (url.startsWith('~')) {
    const expanded = git(dir, '-c', `hornbook.pushPath=${url}`, 'config', '--null', '--path', '--get', 'hornbook.pushPath');
    if (!expanded.ok) return null;
    url = expanded.stdout.slice(0, -1);
  }
  if (!path.isAbsolute(url)) {
    // Git resolves relative push URLs from the worktree root.
    const root = git(dir, 'rev-parse', '--show-toplevel').stdout.replace(/\n$/, '') || dir;
    url = `${root}${path.sep}${url}`;
  }
  // The local receive transport tries these suffixes in this order.
  const base = url.replace(/\/+$/, '');
  for (const suffix of ['/.git', '', '.git/.git', '.git']) {
    const candidate = base + suffix;
    if (!exists(candidate)) continue;
    const resolved = git(dir, 'rev-parse', '--resolve-git-dir', candidate);
    if (resolved.ok) return fs.realpathSync.native(resolved.stdout.replace(/\n$/, ''));
    // An invalid gitfile aborts Git's lookup.
    if (fs.statSync(candidate).isFile()) return null;
  }
  return null;
}

// Origin's push URLs after Git's rewrites; false when Git cannot list them, null when they cannot be read safely.
function originPushUrls(dir) {
  // Git expands push URLs and applies its rewrite and precedence rules without opening a transport.
  const listed = run('git', ['remote', 'get-url', '--push', '--all', 'origin'], { cwd: dir, encoding: 'buffer', allowFail: true });
  if (!listed.ok) return false;
  const config = git(dir, 'config', '--null', '--get-regexp', '^(remote\\.origin\\.(vcs|url|pushurl)|url\\..*\\.(insteadof|pushinsteadof))$');
  if (!config.ok && config.status !== 1) return null;
  // A helper owns routing, and get-url's line delimiters cannot disambiguate embedded newlines.
  for (const entry of config.stdout.split('\0')) {
    if (entry.split('\n', 1)[0] === 'remote.origin.vcs' || entry.indexOf('\n') !== entry.lastIndexOf('\n')) return null;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(listed.stdout).replace(/\n$/, '').split('\n');
  } catch {
    return null;
  }
}

export function hasUnmanagedOriginPushTarget(dir) {
  const urls = originPushUrls(dir);
  if (urls === false) return git(dir, 'remote').stdout.split(/\r?\n/).includes('origin');
  if (urls === null) return true;
  try {
    const bare = fs.realpathSync.native(localRemotePath(dir));
    return !urls.every((url) => localPushRepository(dir, url) === bare)
      || git(dir, `--git-dir=${bare}`, 'rev-parse', '--is-bare-repository').stdout.trim() !== 'true';
  } catch {
    return true;
  }
}

// The real folders of origin's push URLs when every one is a bare repository on this machine, else null (DH-2253).
// shortcut: a network drive mounted as a local path reads as local; telling it apart would need per-platform mount probes.
export function localBareOriginFolders(dir) {
  const urls = originPushUrls(dir);
  if (!urls) return null;
  try {
    const folders = new Set();
    for (const url of urls) {
      // A UNC share or a file:// URL with a host reaches another machine, though localPushRepository would resolve it.
      const file = /^file:\/\/([^/]*)(.*)$/s.exec(url);
      if (file?.[1] || /^[\\/]{2}/.test(file ? decodeURIComponent(file[2]) : url)) return null;
      const folder = localPushRepository(dir, url);
      if (!folder || git(dir, `--git-dir=${folder}`, 'rev-parse', '--is-bare-repository').stdout.trim() !== 'true') return null;
      folders.add(folder);
    }
    return [...folders];
  } catch {
    return null;
  }
}

function addLocalRemote(dir) {
  // Refuse before any folder is made, with the sentence hb apply uses.
  const workTree = git(dir, 'rev-parse', '--is-inside-work-tree');
  if (!workTree.ok || workTree.stdout.trim() !== 'true') throw new Error('not a git work tree; run git init, then hb init --local-remote');
  // A new folder inside another repository would give that repository a private remote; git init makes this folder its own.
  const top = git(dir, 'rev-parse', '--show-toplevel').stdout.trim();
  if (!sameDirectory(fs.realpathSync(top), fs.realpathSync(dir))) throw new Error(`${dir} is inside the git work tree ${top}, not its root; run git init in ${dir} to make it its own repository, then hb init --local-remote (no remote was added to ${top})`);
  if (git(dir, 'remote', 'get-url', 'origin').ok) return null;
  // A detached HEAD has no branch to publish: refused before the store folder is made (DH-1050).
  const current = git(dir, 'symbolic-ref', '--quiet', '--short', 'HEAD');
  if (!current.ok) throw new Error('detached HEAD; run git switch -c main (or git switch -c <branch>) first, then hb init --local-remote');
  let branch = current.stdout.trim();
  // A lone branch that is not main becomes main, so a plain git push keeps publishing to the bare's main (DH-1050); an
  // unborn branch counts as lone. A repository with other branches keeps the branch it is on.
  const branches = git(dir, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').stdout.split('\n').filter(Boolean);
  if (branch !== 'main' && branches.length <= 1) {
    run('git', ['branch', '-m', 'main'], { cwd: dir });
    branch = 'main';
  }
  const bare = localRemotePath(dir);
  // The bare's default branch is main, so a clone of it starts there (DH-1050).
  if (git(bare, 'rev-parse', '--is-bare-repository').stdout.trim() !== 'true') {
    const created = !exists(bare);
    try {
      fs.mkdirSync(bare, { recursive: true });
      run('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    } catch (err) {
      if (created) fs.rmSync(bare, { recursive: true, force: true });
      throw err;
    }
  }
  run('git', ['remote', 'add', 'origin', bare], { cwd: dir });
  run('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: bare });
  // A project without a commit has nothing to publish yet; otherwise the current commit lands on main, tracking it, and
  // Archon's origin/HEAD names it too.
  if (git(dir, 'rev-parse', '--verify', '--quiet', 'HEAD').ok) {
    // The Git LFS pre-push hook puts every reachable LFS object into the bare, as a hard link where it can and as a second
    // copy where it cannot; say so before it starts (DH-1125, #96, DH-2910).
    const lfs = git(dir, 'ls-files', '-z', '--', ':(attr:filter=lfs)').stdout.split('\0').filter(Boolean).length;
    if (lfs > 0) console.error(`lfs: ${lfs} file(s) in this commit are tracked by Git LFS; pushing ${branch} to the new origin ${bare} lets the Git LFS pre-push hook put every LFS object reachable from it into that folder. On the same disk, where that disk allows hard links, the two share the files and it takes almost no extra space; on another disk, or without hard links, it is a second full copy, which for a large repository takes minutes and as much disk again. GIT_LFS_SKIP_PUSH=1 set for hb init --local-remote skips it; see the guide section "Projects that use Git LFS".`);
    const pushed = pushWorkflowRefs(dir, routeGit, ['-q', '-u'], [`${branch}:main`]);
    if (!pushed.ok) throw new Error(`git push -q -u origin ${branch}:main exited ${pushed.status}: ${pushed.err.slice(-800)}`);
    run('git', ['remote', 'set-head', 'origin', 'main'], { cwd: dir });
  } else {
    console.error(`nothing is published yet, because this project has no commit: make the first commit (git add -A, then git commit -m "first commit"), then publish it with git push -u origin ${branch === 'main' ? 'main' : `${branch}:main`}, which also sets the upstream branch`);
  }
  return bare;
}

// Only Claude Code signed in gets the mid-price Claude set; Codex signed in (alone or with Claude) or nothing keeps the default profile.
function chooseModels({ claude, codex }) {
  if (codex) return { set: null, reason: claude ? 'Codex and Claude Code are both signed in' : 'Codex is signed in' };
  if (claude) return { set: 'sonnet-only', reason: 'only Claude Code is signed in' };
  return { set: null, reason: 'no coding tool is signed in' };
}

// The set hb init recommends to Codex accounts; its model and efforts are read from its file (DH-2654).
const RECOMMENDED_SET = 'codex-astra';

// Whether Codex's own saved model list names this model at all these efforts. Read offline; a missing file or any other
// shape is no.
function codexOffers(env, model, efforts) {
  try {
    const { models } = readJson(path.join(codexAccount(env), 'models_cache.json'));
    const offered = models.find((m) => m.slug === model).supported_reasoning_levels.map((l) => l.effort);
    return efforts.every((e) => offered.includes(e));
  } catch { return false; }
}

// hb init's models line for what chooseModels picked: on the Codex default it says who builds and who reviews, and
// recommends RECOMMENDED_SET only when the saved list offers it (DH-2560).
export function modelsLine({ set, reason }, manifestFile, env = process.env, recommended = readModelSet(RECOMMENDED_SET)) {
  const change = `; to change it, edit "modelSet" in ${manifestFile}, then run hb build --bump patch and hb apply`;
  if (set) return `models: modelSet "${set}" (${reason})${change}`;
  const { model, effort } = readJson(baseManifestPath(path.join(builderRoot, 'profiles/default'))).archon;
  const picked = `models: the default Codex ${model} builds at ${effort} effort and reviews at ${effort} effort; hb classes this model as ${modelClassOf(model)}`;
  // shortcut: names one model, the review step's; name both when a recommended set builds and reviews on different models.
  const step = (key) => recommended.entries.find((e) => e.key === key) ?? recommended.entries.find((e) => e.key === 'default');
  const [build, review] = [step('hornbook-task.implement'), step('hornbook-task.review')];
  const [builds, reviews] = [build.effort ?? effort, review.effort ?? effort];
  return codexOffers(env, review.model, [builds, reviews])
    ? `${picked} (${reason}). Codex's saved model list offers ${review.model}: hb recommends "modelSet": "${RECOMMENDED_SET}" (builds at ${builds} effort, reviews at ${reviews})${change}`
    : `${picked} (${reason}; hb cannot tell whether the account offers a newer model)${change}`;
}

// A new project starts small; the owner raises these in the project manifest (DH-814). stepUsd must not exceed runUsd.
export const NEW_PROJECT_LIMITS = { runUsd: 10, stepUsd: 5, dayUsd: 25 };

export function newProjectLimitsLine(dir) {
  const { runUsd, stepUsd, dayUsd } = NEW_PROJECT_LIMITS;
  return `spend limits: $${runUsd} a run, $${stepUsd} a step, $${dayUsd} a day; to raise them, edit limits in ${manifestName(dir)}, then run hb build --bump patch and hb apply. Money limits count charges with known prices. The step cap covers eligible Claude prompts. Codex reports tokens only (set limits.runTokens and limits.dayTokens). Claude subscription estimates count only with limits.countEstimates enabled. See hb guide models#spend-limits.`;
}

// DH-2912: a new project with Git LFS files starts with none of them in its runs, and says so in one line.
const lfsNoteFor = (manifest) => `Git LFS: runs get pointer files and no media ("lfs": { "needs": [] } in ${manifest}); when a check reads media, name its files or their folder in lfs.needs, such as "clips/checks/*.mp4"`;

// A person is human:<name> and an agent <host>:<name>; the same shape integration.allow accepts.
const ACTOR = /^[a-z]+:\S+$/;

// Where the setup actor may land: the branch the new backlog will record. Without an origin it is main, because the next
// step there is --local-remote, which makes main (DH-2723).
function landingBranch(dir) {
  if (!git(dir, 'remote', 'get-url', 'origin').ok) return 'main';
  let route = originRoute;
  try { route = resolveWorkflowRoute(dir, workflowConfig(dir, routeGit), routeGit); } catch { /* hb init warns about an unusable route */ }
  return projectBranch(dir, route, routeGit);
}

export function initProject(dir, { localRemote, platform = hostPlatform(), probe = agentAuth, as } = {}) {
  assertStoreSeparate(dir, userHome());
  // An --as that is not <host>:<name> is refused before anything is written (DH-1050).
  if (as !== undefined && !ACTOR.test(as)) throw new Error(`init refused, nothing written: --as must be <host>:<name>, such as claude:setup, not ${JSON.stringify(as)}`);
  // Before the remote and the manifest: an unsupported machine is refused with nothing written.
  const tools = builderTools();
  assertPlatform(tools, platform);
  const platforms = supportedPlatforms(tools);
  const file = manifestPath(dir);
  const remote = localRemote ? addLocalRemote(dir) : null;
  if (exists(file)) return { manifest: 'exists', remote, checksNote: null, platforms };
  const name = path.basename(dir).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const detected = detectChecks(dir);
  const models = chooseModels(probe());
  const media = git(dir, 'ls-files', '-z', '--', ':(attr:filter=lfs)').stdout !== '';
  writeJson(file, {
    name, version: '0.1.0', extends: 'hb:default', checks: detected.checks, limits: NEW_PROJECT_LIMITS,
    ...(media && { lfs: { needs: [] } }),
    // The plugin's own commands and skills; the review steps have its reviewer texts either way (DH-3173).
    components: { egm: { enabled: false } },
    ...(models.set && { modelSet: models.set }),
    // The setup actor may integrate the project's branches, so the first merge does not refuse (DH-1050).
    ...(as && { integration: { allow: [{ target: landingBranch(dir), actors: [as] }] } }),
  });
  return { manifest: 'created', checks: detected.checks, remote, checksNote: noteFor(detected, path.basename(file)), ...(media && { lfsNote: lfsNoteFor(path.basename(file)) }), platforms, models };
}

export function addComponent(dir, id, kind, { git: repo, local, path: sub }) {
  const m = readProjectManifest(dir);
  m.components ??= {};
  if (m.components[id]) throw new Error(`component ${id} already exists`);
  if (!repo === !local) throw new Error('give exactly one of --git or --local');
  // owner/repo is a repository on github.com; anything else is an address, in the forms a manifest may hold.
  const from = /^\w[\w.-]*\/[\w.-]+$/.test(repo ?? '') ? { repo } : { url: repo };
  if (repo) checkSourceUrl(id, from);
  m.components[id] = { kind, source: repo ? { type: 'git', ...from, ...(sub && { path: sub }) } : { type: 'local', path: local } };
  writeProjectManifest(dir, m);
}

// The release record whose skills say what the workflows require: the candidate for the current version, left by a
// failed apply, else the active release. Reading it resolves no component content and makes no request.
function releaseRecord(dir, m) {
  const candidate = statePath(dir, 'build', `${m.name}-${m.version}`, 'release.json');
  if (exists(candidate)) return readJson(candidate);
  const active = readActive(dir).release;
  const file = active && path.join(releasePath(dir, active), 'release.json');
  return file && exists(file) ? readJson(file) : null;
}

// `null` removes the component, including one inherited through extends.
export function setComponent(dir, id, patch) {
  const m = readProjectManifest(dir);
  if (patch?.enabled === false) {
    const release = releaseRecord(dir, m);
    const required = Object.entries(release?.skills ?? {})
      .filter(([name, s]) => s.component === id && (release.archon?.workflowSkills ?? []).includes(name)).map(([name]) => name);
    if (required.length) {
      throw new Error(`component ${id} supplies ${required.map((n) => `workflow skill ${n}`).join(', ')}; archon.workflowSkills requires ${required.length === 1 ? 'it' : 'them'}, so disabling the component is refused and nothing was written. ${workflowSkillRoute(release, id, required)} See the guide section "Your own version of a workflow skill".`);
    }
  }
  m.components ??= {};
  m.components[id] = patch === null ? null : { ...m.components[id], ...patch };
  writeProjectManifest(dir, m);
}
