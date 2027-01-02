import fs from 'node:fs';
import path from 'node:path';
import { guardActivation } from './activation.mjs';
import { differingSettings, engineHome, providerReceipts, setUpHere } from './archon-home.mjs';
import { takeActivationLock } from './task-launch.mjs';
import { claudeConfig, namedFolder } from './claude-config.mjs';
import { GUIDE_DIR } from './guide.mjs';
import { LICENCE_MANIFEST, isLicenceFile } from './licences.mjs';
import { readRuns } from './evidence.mjs';
import { pinnedArchon, pinnedRtk, toolInstalled, toolPath } from './tools.mjs';
import { HARNESS_GITIGNORE, STATE_GIT_FILES, bareFileName, copyTree, exists, git, hashFile, pruneEmptyDirs, readJson, releaseAttributes, treeHash, userHome, walk, writeFile, writeJson, writeJsonAtomic, writeStateGitFiles } from './util.mjs';
import { builderIdentity, builderRoot, compareHb, hbId } from './identity.mjs';
import { hbOrigin } from './cli-origin.mjs';
import { shellArg } from '../components/backlog/lib/format.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { guardSplitRouting, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { assertStoreSeparate, lockName, RELEASE_LOCK, STATE_DIRS, stateName, statePath, stateRel, workflowLayout, sharedWorkflowFile } from './names.mjs';
import { removeOriginPush, syncOriginPush } from './origin-push.mjs';

// The hb that activates: version, code fingerprint, commit and source; null when it cannot be told (a copy without
// package.json).
const activatingHb = () => { try { const { version, fingerprint, revision, source, sourceContent } = builderIdentity(); return { version, fingerprint, revision, source, sourceContent }; } catch { return null; } };

const stateDir = (p) => statePath(p);
// The managed entry that keeps the machine-local settings file out of Git.
const localExclude = (p) => `**/${stateName(p)}/local.json`;
const releasesDir = (p) => path.join(stateDir(p), 'releases');
const ledgerFile = (p) => path.join(stateDir(p), 'ledger.json');
const activeFile = (p) => path.join(stateDir(p), 'active.json');
const pendingFile = (p) => path.join(stateDir(p), 'pending.json');

export const readActive = (p) => readJson(activeFile(p), { release: null, history: [] });
export const readLedger = (p) => readJson(ledgerFile(p), { files: {}, preexisting: {}, reused: {} });
export const readPending = (p) => readJson(pendingFile(p), null);
export const readLocal = (p) => readJson(path.join(stateDir(p), 'local.json'), { entries: [], skipped: [] });
export const releasePath = (p, id) => path.join(releasesDir(p), id);

const historyOf = (active) => (Array.isArray(active.history) ? active.history : []);
// The Archon engine of a release: as the history records it, else as the release folder names it where that is still there.
// null: the release pins none, or its Archon component is off; undefined: nobody can tell. A recorded name becomes a folder
// name, so any other is ignored.
function engineReader(project, active) {
  const known = new Map();
  const note = (id, engine) => { if (engine === null || bareFileName(engine)) known.set(id, engine); };
  for (const h of historyOf(active)) { note(h?.release, h?.engine); note(h?.from, h?.fromEngine); }
  return (id) => {
    if (known.has(id)) return known.get(id);
    try { return pinnedArchon(readJson(path.join(releasePath(project, id), 'release.json')))?.version ?? null; } catch { return undefined; }
  };
}

// The engine of the active release (`current`), and the last one other than `version` that the project used on this computer
// (`before`): the current one or, going back through the history, the first that was set up here. A pull can bring two updates
// at once, and a folder may be there only because an engine read something in it (DH-3177). null when there is none, and also
// when a release whose engine nobody can tell comes first: an older known one is then no proof (DH-3172).
export function projectEngines(project, version) {
  const active = readActive(project);
  const engineOf = engineReader(project, active);
  const ids = new Set([active.release, ...[...historyOf(active)].reverse().flatMap((h) => [h?.release, h?.from])].filter(Boolean));
  let before = null;
  for (const id of ids) {
    const engine = engineOf(id);
    if (engine === undefined) break;
    if (engine && engine !== version && setUpHere(engine)) { before = engine; break; }
  }
  return { before, current: engineOf(active.release) };
}

// A release that no recorded state names may be discarded and rebuilt at the same version (hb apply, hb upgrade). Unreadable
// or malformed state counts as a name, so a damaged file never loses a release a run or a rollback may still need.
export function neverActivated(project, id) {
  try {
    const active = readActive(project);
    if (active.release === id || (active.history ?? []).some((h) => h?.release === id || h?.from === id)) return false;
    if (readLedger(project).release === id) return false;
    if (readPending(project)?.target === id) return false;
    const runs = readRuns(statePath(project, 'runs.jsonl'));
    return runs.malformed === 0 && !runs.lines.some((line) => line?.release === id);
  } catch { return false; }
}

export { shellArg };

// An argument of a command a person copies: double quotes on Windows, which PowerShell, Command Prompt and Git Bash all accept
// for paths; POSIX quotes elsewhere.
export const printedArg = (arg, platform = process.platform) => (platform !== 'win32' ? shellArg(arg) : /^[A-Za-z0-9_./-]+$/.test(arg) ? arg : `"${arg}"`);

// The files the active ledger names, wherever the release put them (state folder, .archon/, .claude/skills/, .agents/skills/),
// that a Git tree (a commit, or the index as ':0') lacks, sorted. The workflow gate checks every ledger file, and a run executes
// these, so a worktree cut from a tree without one fails late (DH-829, DH-898). Presence only; an unreadable ref lacks nothing.
export function missingFromTree(project, ref) {
  const tree = git(project, 'ls-tree', '-r', '--name-only', '-z', ref);
  if (!tree.ok) return [];
  const have = new Set(tree.stdout.split('\0'));
  return Object.keys(readLedger(project).files ?? {}).filter((rel) => !have.has(rel)).sort();
}

// The names the person sees (ten at most, then the count) and the one command that stages them all, forced because a
// project's own ignore rules may hide these files.
export function missingText(files) {
  const shown = files.slice(0, 10).join(', ');
  return `${shown}${files.length > 10 ? ` and ${files.length - 10} more` : ''}; save them: git add -f -- ${files.map((rel) => shellArg(`:(literal)${rel}`)).join(' ')}`;
}

const BLOCK_START = '# >>> hornbook (managed, regenerated on activation)';
const BLOCK_END = '# <<< hornbook';
// The folder of a project's own surfaces that holds `rel`, or undefined; the state folder is the one the project uses.
const ownRoots = (project) => {
  const state = stateName(project).replace('.', '\\.');
  const own = new RegExp(`^(\\.claude/skills/[^/]+|\\.agents/skills/[^/]+|\\.archon/workflows/(?:hornbook|harness)|${state}/bin|${state}/rules/[^/]+|${state}/codex-hooks/[^/]+)/`);
  return (rel) => rel.match(own)?.[1];
};

// The project folder a surface's skills live in: claude's own, and .agents/skills for every other surface (codex, agents).
const skillFolder = (surface) => (surface === 'claude' ? '.claude/skills' : '.agents/skills');

// The route that makes a project's own skill folder the component's source, printed by the collision and disable
// refusals and documented in the guide. `skillsFolder` is where the project's copy sits, .agents/skills by default.
export function workflowSkillRoute(release, id, names, skillsFolder = '.agents/skills') {
  const plugin = release.components?.[id]?.kind === 'plugin';
  return `To use the files your project already has, make their folder its source: hb component set ${id} kind '"skills"'; hb component set ${id} source '{"type":"local","path":"${skillsFolder}"}'; hb component set ${id} include '${JSON.stringify(names)}'; then hb build --bump patch and hb apply (or hb upgrade).${plugin ? ` Component ${id} is a plugin, so this replaces its Claude plugin hb-${id}; if its hooks or agents are used, add the original plugin as a separate component with codexSkills '[]'.` : ''}`;
}

// The collision note for a project's own copy of a workflow skill: the route above, or '' for any other path.
function skillCollisionNote(release, rel) {
  const m = rel.match(/^\.(claude|agents)\/skills\/([^/]+)\//);
  const id = m && release.skills?.[m[2]]?.component;
  if (!id || !(release.archon?.workflowSkills ?? []).includes(m[2])) return '';
  return `; component ${id} supplies the workflow skill ${m[2]}. ${workflowSkillRoute(release, id, [m[2]], `.${m[1]}/skills`)}`;
}

// The user-level skills folder of the Claude surface for a release: that of the Claude config folder a run uses (src/claude-config.mjs),
// the default one when none is named. Null when HB_CLAUDE_CONFIG_DIR is unusable, so no copy is reused from the wrong folder.
export function claudeSkillsRoot(archon, env = process.env) {
  try { return path.join(namedFolder(claudeConfig(archon, env)) ?? path.join(userHome(env), '.claude'), 'skills'); } catch { return null; }
}

// The active release's Archon facts, or undefined when none can be read (a verify must not fail on unreadable state).
function activeArchon(project) {
  try {
    const id = readActive(project).release;
    return id ? readJson(path.join(releasePath(project, id), 'release.json')).archon : undefined;
  } catch { return undefined; }
}

function userSkillHash(surface, name, claudeSkills) {
  const root = surface === 'claude' ? claudeSkills : path.join(userHome(), skillFolder(surface));
  const dir = root && path.join(root, name);
  return dir && exists(dir) ? treeHash(fs.realpathSync(dir)) : null;
}

// Maps every project path the release owns to its source file in the release.
// With reuse off, every skill is mapped on every surface, as if no user copy matched.
function desiredFiles(release, dir, project, { reuse = true } = {}) {
  const state = stateName(project);
  const claudeSkills = reuse ? claudeSkillsRoot(release.archon) : null;
  const files = new Map();
  const reused = {};
  const add = (prefix, root) => {
    for (const f of walk(path.join(dir, root))) files.set(`${prefix}/${f}`, path.join(dir, root, f));
  };
  add('.claude/skills', 'claude');
  const layout = workflowLayout(dir);
  add(layout.installed, layout.release);
  add(`${state}/bin`, 'bin');
  add(`${state}/rules`, 'rules');
  add(`${state}/codex-hooks`, 'codex-hooks');
  // The release's licence manifest, owned so verify reports it missing or modified. Releases built before it have none.
  if (exists(path.join(dir, LICENCE_MANIFEST))) files.set(`${state}/${LICENCE_MANIFEST}`, path.join(dir, LICENCE_MANIFEST));
  for (const [name, s] of Object.entries(release.skills)) {
    const src = path.join(dir, 'skills', name);
    const hash = treeHash(src);
    for (const surface of s.surfaces) {
      if (reuse && s.reuse && userSkillHash(surface, name, claudeSkills) === hash) {
        reused[`${surface}:${name}`] = hash;
        continue;
      }
      add(`${skillFolder(surface)}/${name}`, `skills/${name}`);
    }
  }
  return { files, reused };
}

function plan(project, desired, ledger, force, pending, release) {
  const ownRoot = ownRoots(project);
  const preexisting = {};
  const conflicts = [];
  const refused = new Set();
  const refuse = (rel, why) => { refused.add(rel); conflicts.push(why); };
  const adopt = new Set();
  const rewrite = new Set();
  const roots = new Set();
  const owned = new Set([...Object.keys(ledger.files), ...Object.keys(pending?.files ?? {})]);
  const matches = (rel, hash) => [ledger.files[rel], ...[pending?.files?.[rel] ?? []].flat()].includes(hash);
  for (const [rel, src] of desired) {
    const target = path.join(project, rel);
    const want = hashFile(src);
    // A root-level file such as LICENSES.md in the state folder has no folder of its own to sweep.
    if (ownRoot(rel)) roots.add(ownRoot(rel));
    if (!exists(target)) continue;
    const have = hashFile(target);
    if (have === want) {
      // DH-1123: an owned copy that differs only in line endings is written with the release's bytes, not adopted.
      if (owned.has(rel) && !ledger.preexisting?.[rel] && !sameBytes(src, target)) { rewrite.add(rel); continue; }
      adopt.add(rel);
      if (ledger.preexisting?.[rel] || (!ledger.files[rel] && !pending?.files?.[rel])) preexisting[rel] = want;
      continue;
    }
    if (!owned.has(rel)) refuse(rel, `collision: ${rel} exists and is not owned by the harness${skillCollisionNote(release, rel)}`);
    else if (!matches(rel, have) && !force) refuse(rel, `modified: ${rel} was edited after activation`);
  }
  for (const root of roots) {
    for (const f of walk(path.join(project, root))) {
      const rel = `${root}/${f}`;
      if (!desired.has(rel) && !owned.has(rel)) conflicts.push(`collision: ${rel} is not owned by the harness${skillCollisionNote(release, rel)}`);
    }
  }
  const stale = [...owned].filter((rel) => !desired.has(rel) && exists(path.join(project, rel)));
  for (const rel of stale) {
    if (!matches(rel, hashFile(path.join(project, rel))) && !force) refuse(rel, `modified: ${rel} was edited after activation`);
  }
  return { conflicts, refused, stale, adopt, rewrite, preexisting };
}

// What activating a release would do to the project's files, read only: activate acts on it and setupPreview counts it.
function planActivation(project, release, dir, force = false) {
  const state = stateName(project);
  const ledger = readLedger(project);
  ledger.files = reconcilePaths(ledger.files, state, 'ledger.json files');
  ledger.preexisting = reconcilePaths(ledger.preexisting, state, 'ledger.json preexisting');
  const { files: desired, reused } = desiredFiles(release, dir, project);
  const prior = readPending(project);
  if (prior) prior.files = reconcilePaths(prior.files, state, 'pending.json files');
  return { ledger, desired, reused, prior, ...plan(project, desired, ledger, force, prior, release) };
}

const nextLedger = (ledger, id, files, { preexisting, reused }) => ({ ...ledger, release: id, files, preexisting, reused });

// activatedBy: the hb that made this release active. A rollback activates an older release on purpose; the release
// gate takes the hb that did it as current, so the project's own recovery step does not lock the project.
// stepCaps is the release's derived step-cap record, which a recovery rebuild reproduces instead of deriving again (DH-1051).
// providerProfileCaps records the per-profile caps the variants were rendered with, so a recovery rebuild reproduces
// them instead of deriving again after the run history changes (DH-1169).
// Each history entry names the engine of the release it activates and of the one it leaves, because an update takes the
// older release's folder out of Git: a computer that pulls the update still knows which key the project used (DH-3172).
function nextActive(project, active, release, { by, action = 'activate', unreadRuns }) {
  const { id } = release;
  const fromEngine = engineReader(project, active)(active.release);
  const history = [...active.history, { release: id, action, from: active.release, at: new Date().toISOString(), engine: pinnedArchon(release)?.version ?? null, ...(fromEngine !== undefined && { fromEngine }), ...(release.backlog ? { scriptHash: release.backlog.scriptHash } : {}), ...(unreadRuns && { unreadableRuns: unreadRuns }) }];
  const providerProfileCaps = release.providerProfiles?.profiles ? Object.fromEntries(release.providerProfiles.profiles.map((p) => [p.id, p.stepCaps])) : null;
  return { release: id, content: release.content, lockFingerprint: release.lockFingerprint, builder: release.builder, ...(release.stepCaps && { stepCaps: release.stepCaps }), ...(providerProfileCaps && { providerProfileCaps }), ...(by && { activatedBy: by }), previous: active.release === id ? active.previous ?? null : active.release, history };
}

// The line of the setup list a path belongs to, first match wins; the last one takes the rest, so no file goes uncounted.
const SETUP_PLACES = [
  ['Claude skills', /^\.claude\//], ['Codex skills', /^\.agents\//], ['Workflows', /^\.archon\//],
  ['Release copy', /^[^/]+\/releases\//], ['Build copy', /^[^/]+\/build\//], ["hb's own scripts", /^[^/]+\/[^/]+\//], ['Manifest and state files', /^/],
];

function setupLines(files) {
  if (!files.length) return ['Nothing would change.'];
  const place = ({ rel }) => SETUP_PLACES.find(([, match]) => match.test(rel))[0];
  const counts = (list) => ['add', 'change', 'remove'].flatMap((kind) => {
    const some = list.filter((f) => f.kind === kind);
    const n = (x) => x.toLocaleString('en-US');
    return some.length ? [`${kind} ${n(some.length)} file${some.length === 1 ? '' : 's'} (${n(some.reduce((sum, f) => sum + f.bytes, 0))} bytes)`] : [];
  }).join(', ');
  const lines = SETUP_PLACES.flatMap(([name]) => {
    const list = files.filter((f) => place(f) === name);
    const folders = [...new Set(list.map(({ rel }) => rel.split('/').slice(0, 2).join('/')))].join(', ');
    return list.length ? [`${name} (${folders}): ${counts(list)}; ${name === 'Build copy' ? 'they stay on this computer' : 'Git saves them'}`] : [];
  });
  return [...lines, `All together: ${counts(files)}`, 'Not counted: tools hb downloads, the backlog checkout and settings only this computer uses, such as .codex/ and local.json; Git saves none of them with the setup.'];
}

// What hb apply would write for a release built in a scratch folder (hb build --dry-run, DH-2567), read only: each file with its
// bytes (the new ones, or those that go), the same as lines for a person, and what makes hb apply refuse; refused files are not counted.
export function setupPreview(project, built) {
  const { id, content } = readJson(path.join(built, 'release.json'));
  const [installed, build] = [releasePath(project, id), statePath(project, 'build', id)];
  const same = (dir) => readJson(path.join(dir, 'release.json'), null)?.content === content;
  // As hb apply: a release no state names is built again, a recorded one keeps its files, and its id never gets other content.
  const fresh = neverActivated(project, id);
  const taken = !fresh && [installed, build].some((dir) => exists(dir) && !same(dir));
  const dir = (!fresh && [installed, build].find(same)) || built;
  const release = readJson(path.join(dir, 'release.json'));
  const active = readActive(project);
  const drift = verify(project);
  const noop = !taken && active.release === id && !drift.length;
  const next = planActivation(project, release, dir);
  const files = [];
  const count = (rel, data) => {
    const file = path.join(project, rel);
    const had = exists(file) ? fs.readFileSync(file) : null;
    if (data === null) files.push({ rel, kind: 'remove', bytes: had.length });
    else if (!had?.equals(data)) files.push({ rel, kind: had ? 'change' : 'add', bytes: data.length });
  };
  for (const [rel, src] of next.desired) {
    if (noop ? next.rewrite.has(rel) : !next.adopt.has(rel) && !next.refused.has(rel)) count(rel, fs.readFileSync(src));
  }
  if (!noop) for (const rel of next.stale) if (!next.refused.has(rel)) count(rel, null);
  for (const [to, from] of [[installed, dir], [build, built]]) {
    if (!fresh && same(to)) continue;
    const rel = (f) => `${path.relative(project, to).replaceAll('\\', '/')}${taken ? ' (new version)' : ''}/${f}`;
    const all = walk(from);
    for (const f of all) count(rel(f), fs.readFileSync(path.join(from, f)));
    if (!taken) for (const f of walk(to)) if (!all.includes(f)) count(rel(f), null);
  }
  const json = (data) => Buffer.from(`${JSON.stringify(data, null, 2)}\n`);
  count(lockName(project), fs.readFileSync(path.join(built, RELEASE_LOCK)));
  if (!noop || !same(build)) count(stateRel(project, '.gitignore'), Buffer.from(HARNESS_GITIGNORE));
  if (!noop) count(stateRel(project, '.gitattributes'), releaseAttributes(stateDir(project), true));
  if (!noop) {
    const owned = Object.fromEntries([...next.desired].filter(([rel]) => !next.preexisting[rel]).map(([rel, src]) => [rel, hashFile(src)]));
    count(stateRel(project, 'ledger.json'), json(nextLedger(next.ledger, id, owned, next)));
    count(stateRel(project, 'active.json'), json(nextActive(project, active, release, { by: activatingHb() })));
  }
  const refused = [...new Set([
    ...(taken ? [`${id} already exists with different content; give the change a new version with hb build --bump patch, then run hb apply`] : []),
    ...drift.filter((line) => line.startsWith('modified:')).map((line) => `${line} was edited after activation`), ...next.conflicts,
  ])];
  return { files, lines: setupLines(files), refused };
}

const sameBytes = (a, b) => fs.readFileSync(a).equals(fs.readFileSync(b));

// Codex (0.177.3) lists skills by name only unless this is off, so an agent cannot see when to load one.
const SHOW_SKILLS = 'features.omit_skill_descriptions = false # false: agents see when to use each skill, true: names only. Added a [features] table? Run hb sync while this line says false; if it says true, move that choice into the table and delete this line.';
// hb's own line, wherever it stands: an hb that does not know it leaves it below the block, like a line of the person's.
// Some Windows programs start the file with a byte order mark (\uFEFF), which Codex takes only as the first character.
const dropShowSkills = (text) => text.replace(/^(\uFEFF?)features\.omit_skill_descriptions = false # false: agents see.*(?:\r?\n|$)/gm, '$1');
// Codex does not start on that line next to a features table of the person's own, or next to their own choice for the same key.
// Only the keys above the first table header and a [features] table can be it: a features entry in a profile is another key.
const featuresText = (text) => text.replace(/^\uFEFF/, '').split(/^(?=[ \t]*\[)/m).filter((part) => !/^[ \t]*\[(?![ \t]*["']?features["']?[ \t]*\])/.test(part)).join('');
const ownFeatures = (text) => /^[ \t]*(?:\[[ \t]*["']?features["']?[ \t]*\]|["']?features["']?[ \t]*(?:=|\.[ \t]*["']?omit_skill_descriptions\b))/m.test(featuresText(text));
const skillsUndecided = (text) => ownFeatures(text) && !/^[^#\n]*omit_skill_descriptions/m.test(featuresText(text));

function applyCodexConfig(project, policy, skipped) {
  const file = path.join(project, '.codex/config.toml');
  const text = exists(file) ? fs.readFileSync(file, 'utf8') : '';
  const body = stripBlock(text);
  if (/^\s*developer_instructions\s*=/m.test(body)) {
    skipped.push(SKIP_DEV_INSTRUCTIONS);
    return null;
  }
  // Root keys must precede any TOML table, so the block goes first, behind a byte order mark.
  const block = `${BLOCK_START}\ndeveloper_instructions = ${JSON.stringify(policy)}\n${ownFeatures(body) ? '' : `${SHOW_SKILLS}\n`}${BLOCK_END}\n`;
  if (git(project, 'ls-files', '--error-unmatch', '.codex/config.toml').ok) {
    skipped.push(SKIP_CONFIG_TRACKED);
    return null;
  }
  if (skillsUndecided(body)) skipped.push(SKIP_FEATURES);
  writeFile(file, body.replace(/^\uFEFF?/, (mark) => mark + block));
  setGitExclude(project, '.codex/config.toml', true);
  return { file: '.codex/config.toml', kind: 'toml-block', created: !text };
}

function stripBlock(text) {
  return dropShowSkills(text.replace(/^(\uFEFF?)# >>> (dev-harness|hornbook) \(managed, regenerated on activation\)\r?\n([\s\S]*?)^# <<< \2\r?\n?/gm,
    (_, mark, name, body) => mark + body.replace(/^[ \t]*developer_instructions[ \t]*=.*(?:\r?\n|$)/gm, '')));
}

// One handler merged into .codex/hooks.json under its event; hb never writes a tracked file (the caller names its skip)
// or one it cannot read.
function addCodexHook(project, { event, matcher, handler }, skipped, trackedSkip) {
  const file = path.join(project, '.codex/hooks.json');
  const rel = '.codex/hooks.json';
  if (git(project, 'ls-files', '--error-unmatch', rel).ok) {
    if (!skipped.includes(trackedSkip)) skipped.push(trackedSkip);
    return null;
  }
  const existed = exists(file);
  let data;
  try { data = readJson(file, { hooks: {} }); } catch { if (!skipped.includes(SKIP_HOOK_JSON)) skipped.push(SKIP_HOOK_JSON); return null; }
  data.hooks ??= {};
  data.hooks[event] ??= [];
  const hook = { ...(matcher !== undefined && { matcher }), hooks: [handler] };
  if (!JSON.stringify(data.hooks[event]).includes(JSON.stringify(handler.command))) data.hooks[event].push(hook);
  writeJson(file, data);
  setGitExclude(project, rel, true);
  return { file: rel, created: !existed };
}

function applyCodexHook(project, command, skipped) {
  const hook = addCodexHook(project, { event: 'PreToolUse', matcher: 'Bash', handler: { type: 'command', command } }, skipped, SKIP_HOOK_TRACKED);
  return hook && { file: hook.file, kind: 'codex-hook', command, created: hook.created };
}

// DH-1618: the handlers a release's plugins add to .codex/hooks.json, each command with ${HB_HOOK_ROOT} set to the
// absolute forward-slash path of the component's installed folder (Codex may run a hook from a subfolder).
const COMPONENT_HOOK = 'codex-component-hook';
const HOOK_KINDS = new Set(['codex-hook', COMPONENT_HOOK]);
function componentHooks(project, release, dir) {
  return Object.entries(release.codexHooks ?? {}).flatMap(([component, name]) => {
    const root = path.join(stateDir(project), 'codex-hooks', component).replaceAll('\\', '/');
    return Object.entries(readJson(path.join(dir, 'codex-hooks', component, name)).hooks).flatMap(([event, groups]) => groups.flatMap((g) =>
      g.hooks.map((h) => ({ component, event, matcher: g.matcher, handler: { ...h, command: h.command.replaceAll('${HB_HOOK_ROOT}', root) } }))));
  });
}

// The events hb writes to in .codex/hooks.json: the RTK hook's, the recorded component handlers' and the release's.
function hookEvents(project, release, dir) {
  const events = new Set(['PreToolUse', ...readLocal(project).entries.filter((e) => e.kind === COMPONENT_HOOK).map((e) => e.event)]);
  try {
    if (release?.codexHooks) for (const h of componentHooks(project, release, dir ?? releasePath(project, release.id))) events.add(h.event);
  } catch { /* an unreadable release adds no event */ }
  return [...events];
}

// The hook holds an absolute tool path, so it must not reach a commit.
function setGitExclude(project, rel, present) {
  const res = git(project, 'rev-parse', '--git-path', 'info/exclude');
  if (!res.ok) return;
  const file = path.resolve(project, res.stdout.trim());
  const start = '# >>> hornbook excludes';
  const end = '# <<< hornbook excludes';
  let text = exists(file) ? fs.readFileSync(file, 'utf8') : '';
  const managed = [];
  text = text.replace(/^# >>> (dev-harness|hornbook) excludes\r?\n([\s\S]*?)^# <<< \1 excludes\r?\n?/gm, (_, name, body) => {
    const entries = body.split(/\r?\n/);
    if (entries.at(-1) === '') entries.pop();
    managed.push(...entries);
    return '';
  });
  const lines = text.split(/\r?\n/);
  if (present && !lines.includes(rel) && !managed.includes(rel)) managed.push(rel);
  if (!present) for (let i = managed.length - 1; i >= 0; i--) if (managed[i] === rel) managed.splice(i, 1);
  if (managed.length) text += `${text && !text.endsWith('\n') ? '\n' : ''}${start}\n${managed.join('\n')}\n${end}\n`;
  writeFile(file, text);
}

function revertEntries(project, entries, warnings, skipHook = false) {
  for (const e of entries) {
    const file = path.join(project, e.file);
    if (skipHook && HOOK_KINDS.has(e.kind)) continue;
    if (!exists(file) || git(project, 'ls-files', '--error-unmatch', e.file).ok) continue;
    if (e.kind === 'toml-block') {
      const text = fs.readFileSync(file, 'utf8');
      const rest = stripBlock(text);
      if (/^\s*developer_instructions\s*=/m.test(rest)) { fs.writeFileSync(file, dropShowSkills(text)); continue; }
      if (rest.trim() || !e.created) fs.writeFileSync(file, rest);
      else fs.rmSync(file);
      setGitExclude(project, e.file, false);
    } else if (HOOK_KINDS.has(e.kind)) {
      if (hookInvalid(project)) { warnings.push(e.file); continue; }
      const event = e.kind === 'codex-hook' ? 'PreToolUse' : e.event;
      const data = readJson(file);
      const list = (data.hooks?.[event] ?? []).filter((h) => !h.hooks?.some((x) => x.command === e.command));
      if (data.hooks?.[event]) data.hooks[event] = list;
      if (!list.length) delete data.hooks?.[event];
      if (e.created && !Object.keys(data.hooks ?? {}).length && Object.keys(data).length <= 1) fs.rmSync(file);
      else writeJson(file, data);
      setGitExclude(project, e.file, false);
    } else warnings.push(`unknown entry kind ${e.kind}`);
    pruneEmptyDirs(project, e.file);
  }
}

// The project's own, tracked .codex/hooks.json: null when the file is not tracked, otherwise whether it already runs RTK
// for Bash commands. hb never writes a tracked file, so there the entry is the project's to add and keep (DH-627).
export function trackedCodexHook(project) {
  if (!git(project, 'ls-files', '--error-unmatch', '.codex/hooks.json').ok) return null;
  try {
    const groups = readJson(path.join(project, '.codex/hooks.json'))?.hooks?.PreToolUse;
    return { present: Array.isArray(groups) && groups.some((g) => g?.matcher === 'Bash' && (g.hooks ?? []).some((h) => h?.type === 'command' && /\brtk(\.exe)?"?\s+hook codex\b/.test(String(h.command ?? '')))) };
  } catch { return { present: false }; }
}

// Whether .codex/hooks.json cannot be read, or an event list hb writes to has the wrong shape.
function hookInvalid(project, events = hookEvents(project)) {
  const file = path.join(project, '.codex/hooks.json');
  if (!exists(file)) return false;
  try {
    const data = readJson(file);
    const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
    if (!object(data) || (data.hooks !== undefined && !object(data.hooks))) return true;
    return events.some((event) => {
      const list = Object.hasOwn(data.hooks ?? {}, event) ? data.hooks[event] : undefined;
      if (list === undefined) return false;
      return !Array.isArray(list) || list.some((entry) => !object(entry) ||
        (entry.hooks !== undefined && (!Array.isArray(entry.hooks) || entry.hooks.some((hook) => !object(hook)))));
    });
  } catch { return true; }
}

// A recorded skip is a receipt, not a fact: it is reported only while its cause is still true. The file skips are
// recomputed from the current files; the RTK skip holds while RTK is missing or its hook is not recorded. A skip this
// release does not know (an entry kind it no longer handles) is replayed as recorded.
const SKIP_DEV_INSTRUCTIONS = '.codex/config.toml already sets developer_instructions; policy not added';
const SKIP_CONFIG_TRACKED = '.codex/config.toml is tracked; policy not added';
const SKIP_FEATURES = '.codex/config.toml already has a features table; omit_skill_descriptions = false not added';
// Never recorded, because a sync repairs it: read from the file when hb doctor asks.
const FEATURES_TWICE = '.codex/config.toml has a features table next to hb\'s omit_skill_descriptions line, and Codex does not start on both; run hb sync to repair it';
const SKIP_HOOK_TRACKED = '.codex/hooks.json is tracked; machine-local RTK hook not added';
const SKIP_HOOK_JSON = '.codex/hooks.json is invalid JSON; hook not added';
const SKIP_HOOK_SHAPE = '.codex/hooks.json is invalid JSON or has invalid shape; hook not added';
const SKIP_COMPONENT_HOOK_TRACKED = '.codex/hooks.json is tracked; component Codex hooks not added';
export const RTK_SKIP = 'RTK tool not installed; Codex hook not added (run hb tools)';
const FILE_SKIPS = new Set([SKIP_DEV_INSTRUCTIONS, SKIP_CONFIG_TRACKED, SKIP_FEATURES, SKIP_HOOK_TRACKED, SKIP_HOOK_JSON, SKIP_HOOK_SHAPE, SKIP_COMPONENT_HOOK_TRACKED]);

// One plain action per skip above; a skip recorded by another release has none and is printed alone.
const SKIP_ADVICE = new Map([
  [SKIP_DEV_INSTRUCTIONS, 'Add the hb policy to your developer_instructions yourself, or leave it as it is. Set omit_skill_descriptions = false under [features] so that Codex shows agents when to use each skill.'],
  [SKIP_CONFIG_TRACKED, 'Untrack .codex/config.toml and run hb sync, or add the hb policy to it yourself and set omit_skill_descriptions = false under [features] so that Codex shows agents when to use each skill.'],
  [SKIP_FEATURES, 'Add omit_skill_descriptions = false to that table so that Codex shows agents when to use each skill, or true to keep names only.'],
  [SKIP_HOOK_TRACKED, 'Untrack .codex/hooks.json and run hb sync, or add the RTK hook to it yourself.'],
  [SKIP_HOOK_JSON, 'Repair .codex/hooks.json, then run hb sync.'],
  [SKIP_COMPONENT_HOOK_TRACKED, 'Untrack .codex/hooks.json and run hb sync, or add the component hooks to it yourself.'],
  [SKIP_HOOK_SHAPE, 'Repair .codex/hooks.json, then run hb sync.'],
  [RTK_SKIP, 'Run hb tools, then hb sync.'],
]);
export const skipAdvice = (skip) => SKIP_ADVICE.get(skip);
// The two skips that leave the policy block out of .codex/config.toml (doctor's rules by context says so).
export const isConfigBlockSkip = (skip) => skip === SKIP_DEV_INSTRUCTIONS || skip === SKIP_CONFIG_TRACKED;

export function liveSkips(project, release, local = readLocal(project)) {
  const live = new Set();
  const config = path.join(project, '.codex/config.toml');
  const text = exists(config) ? fs.readFileSync(config, 'utf8') : '';
  const own = stripBlock(text);
  if (/^\s*developer_instructions\s*=/m.test(own)) live.add(SKIP_DEV_INSTRUCTIONS);
  if (skillsUndecided(own)) live.add(SKIP_FEATURES);
  if (git(project, 'ls-files', '--error-unmatch', '.codex/config.toml').ok) live.add(SKIP_CONFIG_TRACKED);
  // A tracked file that already holds the RTK entry has nothing left to report.
  if (trackedCodexHook(project)?.present === false) live.add(SKIP_HOOK_TRACKED);
  if (git(project, 'ls-files', '--error-unmatch', '.codex/hooks.json').ok) live.add(SKIP_COMPONENT_HOOK_TRACKED);
  if (hookInvalid(project, hookEvents(project, release))) { live.add(SKIP_HOOK_JSON); live.add(SKIP_HOOK_SHAPE); }
  const rtk = pinnedRtk(release);
  const twice = dropShowSkills(text) !== text && ownFeatures(own) ? [FEATURES_TWICE] : [];
  return twice.concat((local.skipped ?? []).filter((skip) => {
    if (skip === RTK_SKIP) return Boolean(rtk) && (!toolInstalled('rtk', rtk) || !local.entries.some((e) => e.kind === 'codex-hook'));
    return FILE_SKIPS.has(skip) ? live.has(skip) : true;
  }));
}

function applyLocal(project, release, dir, skipHook = hookInvalid(project, hookEvents(project, release, dir))) {
  const recorded = readLocal(project).entries;
  revertEntries(project, recorded, [], skipHook);
  const skipped = skipHook ? [SKIP_HOOK_SHAPE] : [];
  // A hook left in an unreadable file stays recorded so a later sync can still remove it.
  const entries = skipHook ? recorded.filter((e) => HOOK_KINDS.has(e.kind)) : [];
  if (release.agents.includes('codex')) {
    const policy = fs.readFileSync(path.join(dir, 'policy.md'), 'utf8');
    const cfg = applyCodexConfig(project, policy, skipped);
    if (cfg) entries.push(cfg);
    const rtk = pinnedRtk(release);
    // Every entry of one apply shares `created`, so the last one reverted removes a file hb made.
    const created = !exists(path.join(project, '.codex/hooks.json'));
    if (skipHook) { /* preserve malformed user file */ } else if (rtk && toolInstalled('rtk', rtk)) {
      const hook = applyCodexHook(project, `"${toolPath('rtk', rtk).replaceAll('\\', '/')}" hook codex`, skipped);
      if (hook) entries.push(hook);
    } else if (rtk) skipped.push(RTK_SKIP);
    if (!skipHook) {
      for (const h of componentHooks(project, release, dir)) {
        const hook = addCodexHook(project, h, skipped, SKIP_COMPONENT_HOOK_TRACKED);
        if (hook) entries.push({ file: hook.file, kind: COMPONENT_HOOK, component: h.component, event: h.event, matcher: h.matcher, command: h.handler.command, created });
      }
    }
  }

  setGitExclude(project, localExclude(project), true);
  writeJson(path.join(stateDir(project), 'local.json'), { entries, skipped });
  syncOriginPush(project);
  return { skipped };
}

export function syncLocal(project) {
  const id = readActive(project).release;
  if (!id) throw new Error('no active release');
  const dir = releasePath(project, id);
  if (!exists(path.join(dir, 'release.json'))) throw new Error(`release ${id} is not installed in ${project}`);
  return { id, ...applyLocal(project, readJson(path.join(dir, 'release.json')), dir) };
}

// The release-level settings file: the retrospective setting and the Jev switch, hashed with the release's content. release.json
// repeats both for readers, so the two copies must agree.
export const SETTINGS_FILE = 'harness-settings.json';
// The Jev marker a build writes when Jev is on: part of the content hash, and the only Jev record of a release built before its
// release.json carried `jev`.
export const JEV_MARKER = 'archon/hornbook/.shared/jev.json';
const settingsKey = (improvement, jev) => JSON.stringify({ improvement: improvement ?? null, jev: jev === true });

// The settings the content hash covers: the settings file when the release has one, otherwise what its Jev marker says.
// A release built before the settings file has no file, and hashes as it did then.
function hashedSettings(dir) {
  if (exists(path.join(dir, SETTINGS_FILE))) return readJson(path.join(dir, SETTINGS_FILE), {});
  return { improvement: null, jev: exists(sharedWorkflowFile(dir, 'jev.json')) };
}

// The Jev switch a release runs with: its own `jev` field, or for a release built before the field, its hashed marker.
export function releaseJev(dir, release) {
  return typeof release.jev === 'boolean' ? release.jev : hashedSettings(dir).jev === true;
}

// An installed release whose folder passes the content hash: { release, dir }, or { missing } / { mismatch }. It keeps no answer:
// callers read twice on purpose, to see a change between the two.
export function readRelease(project, id) {
  // The id can come from a run's own files, so it must name a folder directly under releases.
  return /^[\w+-][\w.+-]*$/.test(id) ? proveRelease(releasePath(project, id)) : { missing: true };
}

// The same for a release folder anywhere, such as a copy that recovery makes.
export function proveRelease(dir) {
  // A folder that lost its release.json is still missing, but its top-level entries say what is left (DH-2201).
  if (!exists(path.join(dir, 'release.json'))) return fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? { missing: true, entries: fs.readdirSync(dir).sort() } : { missing: true };
  const release = readJson(path.join(dir, 'release.json'));
  // A release with the built-in guide leaves its skills/hb-guide out of the hash, as buildRelease does. Older releases
  // hash every file, including a component's own skill named hb-guide, which has a component entry.
  const builtInGuide = release.skills?.['hb-guide'] && !release.skills['hb-guide'].component;
  const inHash = (f) => f !== 'release.json' && f !== RELEASE_LOCK && !isLicenceFile(f) && !(builtInGuide && f.startsWith(GUIDE_DIR));
  if (treeHash(dir, walk(dir).filter(inHash)) !== release.content) return { mismatch: true };
  // A run is judged by the hashed settings. A release.json whose copy differs from them is no release that was built.
  const hashed = hashedSettings(dir);
  // A no-workflows release with neither settings file nor marker has no hashed Jev switch (its legacy content, see build.mjs), so
  // release.json states it and nothing hashed can check it. Every other release is checked against what its content records.
  const unhashedJev = Object.keys(release.gates ?? {}).length === 0 && !exists(path.join(dir, SETTINGS_FILE)) && !exists(sharedWorkflowFile(dir, 'jev.json'));
  if (settingsKey(release.improvement, unhashedJev ? hashed.jev : releaseJev(dir, release)) !== settingsKey(hashed.improvement, hashed.jev)) return { mismatch: true };
  return { release, dir };
}

const GUIDE_COPY = /^\.(claude|agents)\/skills\/hb-guide\//;
// DH-3173: a release built before this holds the guide's pages, and its ledger lists them; rebuilt by this hb, its folder does not.
// Each of those releases held at least these pages, so a page listed without them came from somewhere else.
export const GUIDE_PAGE = /^(\.(?:claude|agents)\/skills\/hb-guide\/guide\/)[^/]+\.md$/;
const OLD_PAGES = ['checks', 'customising', 'findings', 'getting-started', 'landing', 'maintainers', 'models', 'overview', 'parallel', 'roles', 'runs', 'tasks', 'uninstall', 'updating'];
const GUIDE_FILES = ['SKILL.md', 'guide.md']; // the files of the built-in guide on each surface

// Paths and reused keys where a ledger does not match what activating the release would record.
// `project` defaults to the project a release folder (<project>/<state folder>/releases/<id>) sits in.
export function ledgerProblems(release, dir, ledger, project = path.resolve(dir, '..', '..', '..')) {
  const want = desiredFiles(release, dir, project, { reuse: false }).files;
  // A built-in guide is generated, so a baseline may keep the hash of a guide the release no longer carries; its
  // copies must still be present. A component's own hb-guide is part of the content hash and is compared in full.
  // shortcut: the content hash leaves the built-in guide out, so no release attests its text; a run's own baseline
  // ledger keeps the hashes it installed and the gate's drift check holds the worktree to them. A guide changed together
  // with its ledger therefore passes here, as documentation (no gate reads it), and is visible in review as a diff.
  const builtIn = release.skills?.['hb-guide'] && !release.skills['hb-guide'].component;
  const generated = (rel) => builtIn && GUIDE_COPY.test(rel);
  const listed = (rel) => Object.hasOwn(ledger.files ?? {}, rel) || Object.hasOwn(ledger.preexisting ?? {}, rel);
  const oldPage = (rel) => {
    const folder = builtIn && GUIDE_PAGE.exec(rel)?.[1];
    return !!folder && OLD_PAGES.every((page) => listed(`${folder}${page}.md`));
  };
  const out = new Set();
  for (const map of [ledger.files ?? {}, ledger.preexisting ?? {}]) {
    for (const [rel, h] of Object.entries(map)) {
      if (want.has(rel) ? !generated(rel) && hashFile(want.get(rel)) !== h : !oldPage(rel)) out.add(rel);
    }
  }
  const reused = ledger.reused ?? {};
  for (const [key, h] of Object.entries(reused)) {
    const [surface, name] = key.split(':');
    const s = Object.hasOwn(release.skills ?? {}, name) ? release.skills[name] : null;
    if (!s?.reuse || !s.surfaces.includes(surface) || treeHash(path.join(dir, 'skills', name)) !== h) out.add(key);
  }
  for (const rel of want.keys()) {
    if (listed(rel)) continue;
    // A copy is reused under the surface that owns its folder, so a codex copy in .agents/skills is codex:<name>.
    const m = rel.match(/^(\.(?:claude|agents)\/skills)\/([^/]+)\//);
    const s = m && Object.hasOwn(release.skills ?? {}, m[2]) ? release.skills[m[2]] : null;
    const surface = s?.surfaces.find((x) => skillFolder(x) === m[1]);
    if (!surface || !Object.hasOwn(reused, `${surface}:${m[2]}`)) out.add(rel);
  }
  // The built-in guide's files are required whatever the release folder holds: its folder is outside the content hash,
  // so a folder that lost them would otherwise pass, and so would a ledger that omits them.
  if (builtIn) {
    for (const s of release.skills['hb-guide'].surfaces) {
      for (const f of GUIDE_FILES) {
        const rel = `${s === 'claude' ? '.claude' : '.agents'}/skills/hb-guide/${f}`;
        if (!listed(rel)) out.add(rel);
      }
    }
  }
  return [...out];
}

const otherStatePrefix = (state) => `${STATE_DIRS.find((dir) => dir !== state)}/`;

export function needsStateReconciliation(project) {
  const ledger = readLedger(project), pending = readPending(project);
  const prefix = otherStatePrefix(stateName(project));
  return [ledger.files, ledger.preexisting, pending?.files].some((map) =>
    Object.keys(map ?? {}).some((rel) => rel.startsWith(prefix)));
}

function reconcilePaths(map, state, record) {
  const prefix = otherStatePrefix(state);
  return Object.fromEntries(Object.entries(map ?? {}).map(([rel, hash]) => {
    if (!rel.startsWith(prefix)) return [rel, hash];
    const moved = `${state}/${rel.slice(prefix.length)}`;
    if (Object.hasOwn(map, moved)) throw new Error(`activation refused, nothing written: ${record} contains both ${rel} and ${moved}`);
    return [moved, hash];
  }));
}

// Every activating command (apply, upgrade, install, activate, rollback) ends here, so the run guard is made here and
// no option skips it; ignoreUnreadableRuns passes only a run list that could not be read, and is recorded.
// On a private workflow route a backlog payload without the split-routing marker could write to origin (DH-1076).
function guardPayloadRouting(project, dir, id) {
  if (exists(path.join(dir, 'bin/task.mjs')) && workflowConfig(project, routeGit).alias !== 'origin') {
    guardSplitRouting(path.join(dir, 'bin/lib/remotes.mjs'), `release ${id}'s backlog payload`);
  }
}

// The update of a project's own hb clone, run by path: fetch its tags and move it to the release builder's plain version
// tag, or a newer one, in that clone, then `last`: by default the check with the clone's own CLI (DH-1140). Quoting
// follows the shell: Git Bash's single quote, or PowerShell's doubled one.
function cloneUpdate(clone, tag, last = (quote) => `. Check with node ${quote(path.join(clone, 'bin', 'hb.mjs'))} --version`) {
  const commands = (escaped) => {
    const quote = (value) => `'${String(value).replaceAll("'", escaped)}'`;
    return `git -C ${quote(clone)} fetch --tags, then git -C ${quote(clone)} checkout ${quote(tag)} (or a newer version tag)${last(quote)}`;
  };
  const gitBash = commands("'\\''");
  if (process.platform !== 'win32' || (!clone.includes("'") && !String(tag).includes("'"))) return gitBash;
  return `In Git Bash, ${gitBash}. In PowerShell, ${commands("''")}`;
}

// The update of a clone that is installed for the whole machine, for both refusals of an older hb: Git refuses a pull
// on a version tag or a bare commit, which is where the release notes put a clone, so there it moves by tag (DH-2750).
export function sharedUpdate(clone, tag) {
  // Status 1 alone says that HEAD names no branch; a folder Git cannot read keeps the pull.
  const detached = git(clone, 'symbolic-ref', '--quiet', 'HEAD').status === 1;
  return detached ? cloneUpdate(clone, tag, (quote) => `, then npm install -g ${quote(clone)}`) : `git -C ${printedArg(clone)} pull, then npm install -g ${printedArg(clone)}`;
}

export function activate(project, id, { force = false, action = 'activate', ignoreUnreadableRuns = false, onSwitch = () => {}, expectedActive } = {}) {
  const found = readRelease(project, id);
  if (found.missing) throw new Error(`release ${id} is not installed in ${project}`);
  if (found.mismatch) throw new Error('release content hash mismatch');
  if (expectedActive) {
    for (const [field, expected, label] of [
      ['id', expectedActive.release, 'release ID'],
      ['content', expectedActive.content, 'content digest'],
      ['lockFingerprint', expectedActive.lockFingerprint, 'lock fingerprint'],
    ]) {
      if (found.release[field] !== expected) throw new Error(`activation refused, nothing written: retained payload for ${id} does not match the active ${label}`);
    }
  }
  // An hb older than the one that built the release would record itself as its activator and so pass the release check
  // with skills, workflows and a task script it does not know: refused, with the way to the newer hb.
  const by = activatingHb();
  if (by && compareHb(by, found.release.builder) === 'older') {
    // A clone run by path updates itself by tag and leaves any shared install alone; an unreadable origin keeps the
    // shared advice.
    let origin = null;
    try { origin = hbOrigin(project); } catch { /* the PATH probe failed: give the shared advice */ }
    const clone = origin?.kind === 'path' && exists(path.join(origin.path, '.git'));
    const how = clone ? cloneUpdate(origin.path, found.release.builder.version)
      : exists(path.join(builderRoot, '.git')) ? sharedUpdate(builderRoot, found.release.builder.version) : `install the newer hornbook where this one comes from (${builderRoot})`;
    throw new Error(`release ${id} was built by hb ${hbId(found.release.builder)}, which is newer than this hb ${hbId(by)}; nothing was written. Update hb itself first (${how}${clone ? '' : '; hb --version checks it'}), then run this again`);
  }
  guardPayloadRouting(project, found.dir, id);
  // The project launch reservation, from before the run scan until the switch and the pending cleanup are done (DH-1173).
  const releaseLaunch = takeActivationLock(project);
  try {
  const unreadRuns = guardActivation(project, { ignoreUnreadableRuns });
  const { release, dir } = found;
  const { ledger, desired, reused, prior, conflicts, stale, adopt, rewrite, preexisting } = planActivation(project, release, dir, force);
  if (conflicts.length) throw new Error(`activation refused, nothing written:\n  ${conflicts.join('\n  ')}`);

  const active = readActive(project);
  const skipHook = hookInvalid(project, hookEvents(project, release, dir));
  const writes = { ...(prior?.files ?? {}) };
  for (const [rel, src] of desired) if (!preexisting[rel]) writes[rel] = [...new Set([...[writes[rel] ?? []].flat(), hashFile(src)])];
  writeJson(pendingFile(project), { ...prior, target: id, from: active.release, action, files: writes });
  writeStateGitFiles(stateDir(project));
  // --force replaces edited harness files and removes edited stale ones: keep each edited version first, machine-local
  // under the state folder's replaced/ (ignored), so a person can get an edit back. Unedited files hold nothing to lose.
  const lastWritten = (rel) => [ledger.files[rel], ...[prior?.files?.[rel] ?? []].flat()];
  const edited = (rel) => exists(path.join(project, rel)) && !lastWritten(rel).includes(hashFile(path.join(project, rel)));
  // Owned through the ledger or through an interrupted activation's pending record: either way, an edit is kept first.
  const forced = { replaced: [...desired.keys()].filter((rel) => (ledger.files[rel] || prior?.files?.[rel]) && !adopt.has(rel) && !rewrite.has(rel) && edited(rel)), removed: stale.filter(edited) };
  let kept = null;
  if (forced.replaced.length || forced.removed.length) {
    kept = path.join(stateDir(project), 'replaced', new Date().toISOString().replace(/[:.]/g, '-'));
    for (const rel of [...forced.replaced, ...forced.removed]) {
      fs.mkdirSync(path.dirname(path.join(kept, rel)), { recursive: true });
      fs.copyFileSync(path.join(project, rel), path.join(kept, rel));
    }
  }
  for (const rel of stale) {
    fs.rmSync(path.join(project, rel));
    pruneEmptyDirs(project, rel);
  }
  const owned = {};
  for (const [rel, src] of desired) {
    if (!adopt.has(rel)) {
      fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
      fs.copyFileSync(src, path.join(project, rel));
    }
    if (!preexisting[rel]) owned[rel] = hashFile(path.join(project, rel));
  }

  const { skipped } = applyLocal(project, release, dir, skipHook);

  writeJson(ledgerFile(project), nextLedger(ledger, id, owned, { preexisting, reused }));
  const { before } = projectEngines(project);
  writeJsonAtomic(activeFile(project), nextActive(project, active, release, { by, action, unreadRuns }));
  noteOtherSettings(before, pinnedArchon(release)?.version); // first, because a repeat after a failure below has nothing to compare
  onSwitch(id);
  fs.rmSync(pendingFile(project));
  return { id, written: desired.size - adopt.size, adopted: adopt.size, removed: stale.length, reused: Object.keys(reused).length, skipped, ignored: ignoredPaths(project, Object.keys(owned)),
    forced: kept ? { kept: path.relative(project, kept).replaceAll('\\', '/'), ...forced } : null };
  } finally { releaseLaunch(); }
}

// Another engine has a folder of its own, so another key or setting may count from this switch on: said on stderr, one line
// for each file. `before` is the last engine used on this computer, not always that of the release left just now. A folder
// without a provider is not set up yet; its first setup compares (registerProviders, DH-3172).
function noteOtherSettings(before, engine) {
  if (!engine || !before || engine === before) return;
  let ready = true;
  try { ready = providerReceipts(engineHome(engine)).length > 0; } catch { /* a damaged receipt: the folder is in use */ }
  if (ready) for (const line of differingSettings(before, engine)) console.error(line);
}

// What --force did to edited harness files, for the person: each path replaced or removed, and where the edits are kept.
export const forcedLines = (forced) => (forced ? [
  `--force replaced ${forced.replaced.length} and removed ${forced.removed.length} edited harness file(s); your versions are kept in ${forced.kept}:`,
  ...forced.replaced.map((rel) => `  replaced ${rel}`), ...forced.removed.map((rel) => `  removed ${rel}`),
] : []);

// Worktrees hold tracked files only, so ignored surfaces would be missing from runs.
function ignoredPaths(project, rels) {
  if (!git(project, 'rev-parse', '--git-dir').ok) return [];
  const roots = [...new Set(rels.map(ownRoots(project)).filter(Boolean))];
  return roots.filter((r) => git(project, 'check-ignore', '-q', `${r}/x`).ok);
}

export function install(project, releaseDir, { activateNow = true, force = false, ignoreUnreadableRuns = false, onSwitch } = {}) {
  const release = readJson(path.join(releaseDir, 'release.json'));
  const dest = releasePath(project, release.id);
  if (exists(dest)) {
    const have = readJson(path.join(dest, 'release.json'));
    if (have.content !== release.content) throw new Error(`${release.id} is installed with different content`);
  } else {
    copyTree(releaseDir, `${dest}.tmp`);
    fs.renameSync(`${dest}.tmp`, dest);
  }
  if (!activateNow) return { id: release.id, activated: false };
  const current = readActive(project).release;
  if (current === release.id && verify(project).length === 0) {
    const found = readRelease(project, release.id);
    if (!found.release) throw new Error('release content hash mismatch');
    // workflowRemote is not part of the build: a route set after activation rebuilds the same release, whose task script hb apply then runs.
    guardPayloadRouting(project, found.dir, release.id);
    // Re-activating the same release is a no-op for project files, but not for the machine-local entries: a tool
    // installed since the last activation (hb tools) must get its hook now, and an old skip must stop being reported.
    // DH-1123: a copy differing only in line endings gets the release's bytes in place; no ledger hash changes, so no activation.
    for (const [rel, src] of lineEndingCopies(project)) {
      const target = path.join(project, rel);
      fs.copyFileSync(src, `${target}.hb-tmp`);
      fs.renameSync(`${target}.hb-tmp`, target);
    }
    applyLocal(project, found.release, found.dir);
    return { id: release.id, activated: true, noop: true };
  }
  return { ...activate(project, release.id, { force, ignoreUnreadableRuns, onSwitch }), activated: true };
}

export function rollback(project, { to, force = false, ignoreUnreadableRuns = false } = {}) {
  const active = readActive(project);
  const target = to ?? active.previous;
  if (!target) throw new Error('no previous release recorded');
  return activate(project, target, { force, action: 'rollback', ignoreUnreadableRuns });
}

// What the harness needs to run; every other file under the state folder is a record (run log, saved releases, ...).
const STATE_FILES = ['ledger.json', 'active.json', 'pending.json', 'local.json', 'ui.json', 'providers.json', ...Object.keys(STATE_GIT_FILES)];

// The owned files that are there: those unchanged since hb wrote them (uninstall removes them) and the edited ones (it keeps them).
function ownedFiles(project) {
  const ledger = readLedger(project);
  const pending = readJson(pendingFile(project), null);
  const removable = [];
  const kept = [];
  for (const rel of new Set([...Object.keys(ledger.files), ...Object.keys(pending?.files ?? {})])) {
    const file = path.join(project, rel);
    if (!exists(file)) continue;
    ([ledger.files[rel], ...[pending?.files?.[rel] ?? []].flat()].includes(hashFile(file)) ? removable : kept).push(rel);
  }
  return { removable, kept };
}

// What uninstall(project, { removeRecords: true }) would remove, counted without removing: the owned files, and the other
// files under the state folder (state files and records) that are not an edited owned file.
export function uninstallCounts(project) {
  const { removable, kept } = ownedFiles(project);
  const owned = new Set([...removable, ...kept]);
  const records = walk(stateDir(project), new Set()).filter((f) => !owned.has(stateRel(project, f))
    && (f !== '.gitattributes' || releaseAttributes(stateDir(project), false)?.length === 0)).length;
  return { files: removable.length, records };
}

// Records stay unless removeRecords is set; the result names the top-level entries of the state folder that stayed or went.
export function uninstall(project, { removeRecords = false } = {}) {
  assertStoreSeparate(project, userHome(), { inspectStore: removeRecords });
  if (removeRecords && process.env.HB_READONLY) throw new Error('hb uninstall --remove-records cannot run inside a workflow run (HB_READONLY is set)');
  const state = stateName(project);
  const { removable, kept } = ownedFiles(project);
  let removed = 0;
  for (const rel of removable) {
    fs.rmSync(path.join(project, rel));
    removed++;
    pruneEmptyDirs(project, rel);
  }
  revertEntries(project, readLocal(project).entries, kept);
  setGitExclude(project, localExclude(project), false);
  setGitExclude(project, '.codex/config.toml', false);
  setGitExclude(project, '.codex/hooks.json', false);
  removeOriginPush(project);
  // Edited owned files under the state folder are kept and are not records; of the rest, the state files go, and the records only on request.
  const dir = stateDir(project);
  const edited = new Set(kept.filter((rel) => rel.startsWith(`${state}/`)).map((rel) => rel.slice(state.length + 1)));
  const top = (f) => f.split('/')[0];
  const wentRecords = new Set();
  for (const f of walk(dir, new Set())) {
    const isState = STATE_FILES.includes(f);
    if (edited.has(f) || !(isState || removeRecords)) continue;
    if (f === '.gitattributes') {
      const remaining = releaseAttributes(dir, false);
      if (remaining === null || remaining.length) {
        if (remaining) writeFile(path.join(dir, f), remaining);
        edited.add(f);
        kept.push(stateRel(project, f));
        continue;
      }
    }
    fs.rmSync(path.join(dir, f), { force: true });
    pruneEmptyDirs(dir, f);
    if (!isState) wentRecords.add(top(f));
  }
  const recordsKept = [...new Set(walk(dir, new Set()).filter((f) => !edited.has(f)).map(top))].sort();
  // The state folder's own rule, not the repository's shared exclude file: git ignores the records and this file in this working tree.
  if (recordsKept.length) writeFile(path.join(dir, '.gitignore'), `${HARNESS_GITIGNORE}.gitignore\n`);
  else if (!edited.size) fs.rmSync(dir, { recursive: true, force: true });
  return { removed, kept, records: { kept: recordsKept, removed: [...wentRecords].sort() } };
}

// The folders hb runs the task script from: its programs and its grooming rules, under either state folder.
export const inStateScripts = (p) => STATE_DIRS.some((d) => p.includes(`${d}/bin/`) || p.includes(`${d}/rules/`));

// Differences between the ledger and the project; empty means no drift. `only` narrows both to the folders it accepts.
export function surfaceFiles(project, ledger = readLedger(project), only = () => true) {
  const root = path.join(project, '.claude/skills');
  const skills = exists(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith('hb-')).map((e) => `.claude/skills/${e.name}`) : [];
  const owned = Object.keys({ ...ledger.files, ...ledger.preexisting }).map(ownRoots(project)).filter(Boolean);
  const rulesRoot = statePath(project, 'rules');
  const rules = exists(rulesRoot) ? fs.readdirSync(rulesRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `${stateName(project)}/rules/${e.name}`) : [];
  return [...new Set([workflowLayout(project, 'installed').installed, stateRel(project, 'bin'), ...rules, ...skills, ...owned])].filter((r) => only(`${r}/`)).flatMap((r) => walk(path.join(project, r), new Set()).map((f) => `${r}/${f}`));
}

// The complete managed-surface set, shared by live recording and the trusted groom proof producer.
export function surfaceDrift(project, ledger = readLedger(project), only = () => true) {
  const problems = [];
  for (const [rel, hash] of Object.entries({ ...ledger.files, ...ledger.preexisting })) {
    if (!only(rel)) continue;
    const file = path.join(project, rel);
    let now = null;
    try { now = hashFile(file); } catch (e) { if (exists(file)) throw e; }
    if (now !== hash) problems.push({ rel, kind: now === null ? 'missing' : 'modified' });
  }
  for (const rel of surfaceFiles(project, ledger, only)) {
    if (!ledger.files[rel] && !ledger.preexisting?.[rel]) problems.push({ rel, kind: 'unowned' });
  }
  return problems;
}

// One line per reused copy that changed or went missing; hb apply writes the release's own copy into the project.
export function verifyReused(ledger, claudeSkills = claudeSkillsRoot(undefined)) {
  return Object.entries(ledger.reused).flatMap(([key, hash]) => {
    const [surface, name] = key.split(':');
    return userSkillHash(surface, name, claudeSkills) !== hash
      ? [`reused skill ${skillFolder(surface)}/${name}: your own copy changed or is missing; run hb apply`] : [];
  });
}

// DH-1123: the owned files (the ledger's files) whose bytes differ from the active release's copy while their line-ending-blind
// hashes match, as [project path, release file] pairs; [] without a readable active release. Drift stays blind to them.
export function lineEndingCopies(project) {
  const { release: id } = readActive(project);
  const found = id ? readRelease(project, id) : {};
  if (!found.release) return [];
  const { files } = desiredFiles(found.release, found.dir, project);
  return Object.keys(readLedger(project).files).flatMap((rel) => {
    const src = files.get(rel);
    const target = path.join(project, rel);
    return src && exists(target) && !sameBytes(src, target) && hashFile(src) === hashFile(target) ? [[rel, src]] : [];
  });
}

const driftLine = ({ rel, kind }) => `${kind}: ${rel}`;

// What verify() says about the files the task script runs from, without reading any other (DH-3186): the question before
// hb task, hb deliver, hb lane and hb pump run it.
export const verifyScripts = (project) => surfaceDrift(project, readLedger(project), inStateScripts).map(driftLine);

export function verify(project) {
  const ledger = readLedger(project);
  const problems = surfaceDrift(project, ledger).map(driftLine);
  problems.push(...verifyReused(ledger, claudeSkillsRoot(Object.keys(ledger.reused ?? {}).length ? activeArchon(project) : undefined)));
  if (exists(pendingFile(project))) problems.push(`interrupted activation: ${readJson(pendingFile(project)).target}`);
  return problems;
}
