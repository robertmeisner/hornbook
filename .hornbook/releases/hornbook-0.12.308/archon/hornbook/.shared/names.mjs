import fs from 'node:fs';
import path from 'node:path';

// The one lookup of the project's settings file, pin file (DH-803) and state folder (DH-804). components/backlog/lib/names.mjs
// and components/workflows/.shared/names.mjs are byte-identical copies, because a component cannot import src.
// A test keeps them equal; edit all three together.
const FILES = {
  manifest: { current: 'hornbook.json', old: 'harness.json' },
  lock: { current: 'hornbook.lock.json', old: 'harness.lock.json' },
};
const PAIRS = { ...FILES, state: { current: '.hornbook', old: '.harness' } };
// The lock inside a release folder is not the project's pin file: it keeps its name, a part of the release's content.
export const RELEASE_LOCK = 'harness.lock.json';

export const WORKFLOW_RENAMES = Object.freeze({
  'harness-adjudicate': 'hornbook-adjudicate',
  'harness-groom': 'hornbook-groom',
  'harness-integrate': 'hornbook-integrate',
  'harness-recheck': 'hornbook-recheck',
  'harness-selftest': 'hornbook-selftest',
  'harness-task': 'hornbook-task',
});
const oldWorkflows = Object.fromEntries(Object.entries(WORKFLOW_RENAMES).map(([old, current]) => [current, old]));
export const currentWorkflow = (name) => Object.hasOwn(WORKFLOW_RENAMES, name) ? WORKFLOW_RENAMES[name] : name;

const layout = (pack) => ({ pack, release: `archon/${pack}`, installed: `.archon/workflows/${pack}` });
export const WORKFLOW_LAYOUT = layout('hornbook');
export const OLD_WORKFLOW_LAYOUT = layout('harness');

// Match the files counted by the release tree hash, including nested shared files.
function hasWorkflowFiles(dir) {
  if (!fs.existsSync(dir)) return false;
  return fs.readdirSync(dir, { withFileTypes: true }).some((entry) =>
    entry.name !== '.git' && entry.name !== 'node_modules' &&
    (!entry.isDirectory() || hasWorkflowFiles(path.join(dir, entry.name))));
}

// Layout is part of a release's hashed tree. Even a release with only .shared files identifies its layout.
export function workflowLayout(dir, root = 'release') {
  if (root === 'release') {
    return hasWorkflowFiles(path.join(dir, OLD_WORKFLOW_LAYOUT.release)) && !hasWorkflowFiles(path.join(dir, WORKFLOW_LAYOUT.release))
      ? OLD_WORKFLOW_LAYOUT : WORKFLOW_LAYOUT;
  }
  if (!has(dir, OLD_WORKFLOW_LAYOUT[root])) return WORKFLOW_LAYOUT;
  if (!has(dir, WORKFLOW_LAYOUT[root])) return OLD_WORKFLOW_LAYOUT;
  if (root === 'installed') {
    // An unowned file can keep an inactive pack's directory on disk after a switch.
    try {
      const ledger = JSON.parse(fs.readFileSync(statePath(dir, 'ledger.json'), 'utf8'));
      const files = Object.keys({ ...ledger.files, ...ledger.preexisting });
      if (files.some((f) => f.startsWith(`${OLD_WORKFLOW_LAYOUT.installed}/`)) &&
          !files.some((f) => f.startsWith(`${WORKFLOW_LAYOUT.installed}/`))) return OLD_WORKFLOW_LAYOUT;
    } catch { /* fall back to the current managed path */ }
  }
  return WORKFLOW_LAYOUT;
}
export function workflowFile(dir, name, root = 'release') {
  const layout = workflowLayout(dir, root);
  if (layout === OLD_WORKFLOW_LAYOUT && Object.hasOwn(oldWorkflows, name)) name = oldWorkflows[name];
  return path.join(dir, layout[root], name, `${name}.yaml`);
}
export function sharedWorkflowFile(dir, file, root = 'release') {
  return path.join(dir, workflowLayout(dir, root)[root], '.shared', file);
}

export const workflowMigration = (manifest = 'the project manifest') => [
  'Workflow rename: finish or stop affected runs before switching releases.',
  'In project-owned commands and CI, replace these built-in workflow names:',
  ...Object.entries(WORKFLOW_RENAMES).map(([old, current]) => `  ${old} → ${current}`),
  'In workflow-models.yaml, change the workflow qualifier and keep the step and value.',
  `In ${manifest}, update the affected components.<id>.include directory or YAML paths to the new names.`,
  `In custom workflows, replace ${OLD_WORKFLOW_LAYOUT.installed}/.shared/ with ${WORKFLOW_LAYOUT.installed}/.shared/ in shared gate paths.`,
  'After editing project-owned references, run or retry hb upgrade --bump patch if the new release is not yet active.',
];

// A broken link still occupies a name and must never be replaced by a move.
const occupied = (file) => {
  try { fs.lstatSync(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
};
export function storePath(home) {
  const current = path.join(home, '.hornbook');
  const old = path.join(home, '.dev-harness');
  return occupied(current) || !occupied(old) ? current : old;
}

const has = (dir, name) => occupied(path.join(dir, name));
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const fromRoot = (dir) => `From the project root (use Git Bash on Windows): cd -- ${quote(path.resolve(dir).split(path.sep).join('/'))}`;
const stateMoveSafety = 'For any project state folder move, confirm the entry belongs to this project and confirm both source and destination are separate from the user store (HB_HOME or your home, including through links). If you cannot confirm separation, resolve it before moving anything. Pause admissions and settle runs and launches before moving project state.';
const moveHelp = (source, dest) => [
  `Check tracking: git ls-files -- ${source}`,
  `Confirm ${dest} is vacant, including dangling links. If occupied, stop and resolve it before moving.`,
  `For tracked paths: test ! -e ${dest} && test ! -L ${dest} && git mv -- ${source} ${dest}`,
  `Otherwise: test ! -e ${dest} && test ! -L ${dest} && mv -- ${source} ${dest}`,
].join('\n');
const retryMove = 'Retry with hb upgrade --bump patch (add --locked to keep the pinned components), then verify with hb doctor.';

function parkHelp(dir, source) {
  const base = `${source}.backup`;
  let dest = base;
  for (let n = 1; has(dir, dest); n++) dest = `${base}.${n}`;
  return moveHelp(source, dest);
}

function collision(dir, kind, current, old) {
  return [
    `both ${current} and ${old} exist in ${path.resolve(dir)}. Identify the authoritative entry and park only the other one at a vacant backup path. Keep both copies.`,
    fromRoot(dir),
    ...(kind === 'state' ? [stateMoveSafety] : []),
    parkHelp(dir, old),
    parkHelp(dir, current),
    retryMove,
  ].join('\n');
}

// The name a project uses for `kind`: the new name when present, the old one when only it exists, else the new name.
// A pin file not written yet follows the settings file, so a project with the old settings file never gets a second
// naming beside it. Both of a pair present is refused, because two files would disagree about one project. Nothing is
// remembered: the answer is read again at every call, because the folder can change name during one process.
function nameIn(dir, kind) {
  const { current, old } = PAIRS[kind];
  const present = has(dir, current), legacy = has(dir, old);
  if (present && legacy) throw new Error(collision(dir, kind, current, old));
  if (kind !== 'state' && (present || legacy)) {
    const selected = present ? current : old;
    // A dangling settings or pin entry must not be used as a write destination.
    if (!fs.existsSync(path.join(dir, selected))) throw new Error([
      `cannot read ${selected} in ${path.resolve(dir)}. Repair the link or park the entry before retrying.`,
      fromRoot(dir),
      parkHelp(dir, selected),
    ].join('\n'));
  }
  if (present) return current;
  return legacy || (kind === 'lock' && nameIn(dir, 'manifest') === FILES.manifest.old) ? old : current;
}

// The folder that holds the project's release, run records and scripts, as a bare name: .hornbook, or .harness when only that exists.
export const stateName = (dir) => nameIn(dir, 'state');
export const statePath = (dir, ...rel) => path.join(dir, stateName(dir), ...rel);

// Resolve links before their '..' components, including links whose targets do not exist yet.
// An absolute path is walked as written: path.resolve would collapse a '..' before the link ahead of it is followed.
export function prospectiveRealpath(file) {
  try { return fs.realpathSync.native(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const absolute = path.isAbsolute(file) ? file : path.resolve(file), root = path.parse(absolute).root;
  const parts = (value) => value.split(process.platform === 'win32' ? /[\\/]+/ : /\/+/).filter(Boolean);
  let dir = root, pending = parts(absolute.slice(root.length)), links = 0;
  while (pending.length) {
    const part = pending.shift();
    if (part === '.') continue;
    if (part === '..') { dir = path.dirname(dir); continue; }
    const next = path.join(dir, part);
    let stat;
    try { stat = fs.lstatSync(next); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!stat?.isSymbolicLink()) { dir = next; continue; }
    if (++links > 40) throw new Error(`too many links resolving ${file}`);
    const target = fs.readlinkSync(next);
    if (path.isAbsolute(target)) dir = path.parse(target).root;
    pending = [...parts(path.isAbsolute(target) ? target.slice(path.parse(target).root.length) : target), ...pending];
  }
  return dir;
}
export const within = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
export function assertStoreSeparate(project, home, { inspectStore = false } = {}) {
  nameIn(project, 'manifest');
  nameIn(project, 'lock');
  const selected = statePath(project), store = storePath(home);
  // A new store can create the current state name beside an existing legacy state folder.
  const pairs = [[store, selected], [store, path.join(project, '.hornbook')], [path.join(home, '.hornbook'), selected]];
  const legacy = path.join(project, '.harness');
  if (occupied(legacy)) pairs.push([store, legacy], [path.join(home, '.hornbook'), legacy]);
  for (const [storeFile, stateFile] of pairs) {
    const resolved = prospectiveRealpath(storeFile), state = prospectiveRealpath(stateFile);
    if (within(state, resolved) || within(resolved, state)) {
      const error = new Error(`user store ${storeFile} and project state ${stateFile} overlap; use a separate HB_HOME or project`);
      error.code = 'HB_STORE_OVERLAP';
      throw error;
    }
  }
  if (inspectStore && occupied(store)) {
    // Below the roots checked above only a link can put store data inside project state, so each link's target is
    // checked once and never entered: no loop, and nothing outside the store is read. Real folders are walked as they are.
    // shortcut: the walk reads every folder of the store, so a very large store makes record deletion slow; add an index if that bites.
    const state = prospectiveRealpath(selected);
    const refuse = (code, message) => Object.assign(new Error(message), { code });
    const unreadable = (what, file, e) => refuse('HB_STORE_UNREADABLE', `cannot ${what} ${file} (${e.code ?? e.message}), so hb cannot tell whether the user store overlaps project state ${selected}; fix it or use a separate HB_HOME or project`);
    const scan = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { throw unreadable('read user store folder', dir, e); }
      for (const entry of entries) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) { scan(file); continue; }
        if (!entry.isSymbolicLink()) continue;
        let target;
        try { target = prospectiveRealpath(file); } catch (e) { throw unreadable('resolve user store link', file, e); }
        if (within(target, state) || within(state, target)) throw refuse('HB_STORE_OVERLAP', `user store ${file} and project state ${selected} overlap; use a separate HB_HOME or project`);
      }
    };
    scan(store);
  }
}
// The same under the project, as a slash path for a git argument or a message; `rel` is a path under the folder.
export const stateRel = (dir, rel) => (rel ? `${stateName(dir)}/${rel}` : stateName(dir));
// Both folder names, the new one first, for a git ref or a history that can hold either.
export const STATE_DIRS = [PAIRS.state.current, PAIRS.state.old];
// The state folder inside a release's content hash is part of that content, so it keeps the old name for every project.
export const DIGEST_STATE = PAIRS.state.old;
// `file` under the state folder of git ref `ref`, new folder first, so a ref cut before the new name still reads.
// `show(spec)` is the caller's `git show`, returning { status, stdout }; the last result is returned when none exists.
export function showState(show, ref, file) {
  let res;
  for (const dir of STATE_DIRS) if ((res = show(`${ref}:${dir}/${file}`)).status === 0) return res;
  return res;
}

export const manifestName = (dir) => nameIn(dir, 'manifest');
export const lockName = (dir) => nameIn(dir, 'lock');
export const manifestPath = (dir) => path.join(dir, manifestName(dir));
export const lockPath = (dir) => path.join(dir, lockName(dir));

// Every name the settings and pin files can have, for lists that must cover a project of either naming.
export const SETTINGS_FILES = Object.values(FILES).flatMap((f) => [f.current, f.old]);

// Both manifest names, the new one first: a base, a profile or a commit written by others can carry either.
export const MANIFEST_NAMES = [FILES.manifest.current, FILES.manifest.old];
// Both pin file names, the new one first.
export const LOCK_NAMES = [FILES.lock.current, FILES.lock.old];
export const baseManifestPath = (dir) => MANIFEST_NAMES.map((f) => path.join(dir, f)).find((f) => fs.existsSync(f)) ?? null;

// The old files a project holds, each as its name; the lookup refuses a project that holds both of a pair.
export const oldNamesIn = (dir) => Object.keys(PAIRS).filter((k) => nameIn(dir, k) === PAIRS[k].old && has(dir, PAIRS[k].old)).map((k) => PAIRS[k].old);

// The stderr notice for a project that still uses the old names, or null. hb prints it once per process tree:
// the environment mark keeps the hosts and scripts it starts from printing it again.
export function oldNamesNotice(dir) {
  const old = oldNamesIn(dir);
  if (!old.length || process.env.HB_OLD_NAMES_NOTICED) return null;
  process.env.HB_OLD_NAMES_NOTICED = '1';
  const moves = Object.values(PAIRS).filter((f) => old.includes(f.old));
  const now = moves.map((f) => f.current);
  const list = (names) => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return [
    `hb: this project still uses ${list(old)}; the new name${now.length > 1 ? 's are' : ' is'} ${list(now)}`,
    fromRoot(dir),
    ...(old.includes(PAIRS.state.old) ? [stateMoveSafety] : []),
    ...moves.map(({ old, current }) => moveHelp(old, current)),
    retryMove,
  ].join('\n');
}
