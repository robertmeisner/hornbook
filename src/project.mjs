import fs from 'node:fs';
import path from 'node:path';
import { toolInstalled, toolPath } from './tools.mjs';
import { HARNESS_GITIGNORE, copyTree, exists, git, hashFile, pruneEmptyDirs, readJson, treeHash, userHome, walk, writeFile, writeJson } from './util.mjs';

const stateDir = (p) => path.join(p, '.harness');
const releasesDir = (p) => path.join(stateDir(p), 'releases');
const ledgerFile = (p) => path.join(stateDir(p), 'ledger.json');
const activeFile = (p) => path.join(stateDir(p), 'active.json');
const pendingFile = (p) => path.join(stateDir(p), 'pending.json');

export const readActive = (p) => readJson(activeFile(p), { release: null, history: [] });
export const readLedger = (p) => readJson(ledgerFile(p), { files: {}, reused: {} });
export const readLocal = (p) => readJson(path.join(stateDir(p), 'local.json'), { entries: [], skipped: [] });
export const releasePath = (p, id) => path.join(releasesDir(p), id);

const BLOCK_START = '# >>> dev-harness (managed, regenerated on activation)';
const BLOCK_END = '# <<< dev-harness';
const OWN_ROOTS = (rel) => rel.match(/^(\.claude\/skills\/[^/]+|\.agents\/skills\/[^/]+|\.archon\/workflows\/harness)\//)?.[1];

function userSkillHash(surface, name) {
  const dir = path.join(userHome(), surface === 'claude' ? '.claude/skills' : '.agents/skills', name);
  return exists(dir) ? treeHash(fs.realpathSync(dir)) : null;
}

// Maps every project path the release owns to its source file in the release.
function desiredFiles(release, dir) {
  const files = new Map();
  const reused = {};
  const add = (prefix, root) => {
    for (const f of walk(path.join(dir, root))) files.set(`${prefix}/${f}`, path.join(dir, root, f));
  };
  add('.claude/skills', 'claude');
  add('.archon/workflows/harness', 'archon/harness');
  for (const [name, s] of Object.entries(release.skills)) {
    const src = path.join(dir, 'skills', name);
    const hash = treeHash(src);
    for (const surface of s.surfaces) {
      const base = surface === 'claude' ? '.claude/skills' : '.agents/skills';
      if (s.reuse && userSkillHash(surface, name) === hash) {
        reused[`${surface}:${name}`] = hash;
        continue;
      }
      add(`${base}/${name}`, `skills/${name}`);
    }
  }
  return { files, reused };
}

function plan(project, desired, ledger, force) {
  const conflicts = [];
  const adopt = new Set();
  const roots = new Set();
  for (const [rel, src] of desired) {
    const target = path.join(project, rel);
    const want = hashFile(src);
    roots.add(OWN_ROOTS(rel));
    if (!exists(target)) continue;
    const have = hashFile(target);
    if (have === want) { adopt.add(rel); continue; }
    if (!ledger.files[rel]) conflicts.push(`collision: ${rel} exists and is not owned by the harness`);
    else if (ledger.files[rel] !== have && !force) conflicts.push(`modified: ${rel} was edited after activation`);
  }
  for (const root of roots) {
    for (const f of walk(path.join(project, root))) {
      const rel = `${root}/${f}`;
      if (!desired.has(rel) && !ledger.files[rel]) conflicts.push(`collision: ${rel} is not owned by the harness`);
    }
  }
  const stale = Object.keys(ledger.files).filter((rel) => !desired.has(rel) && exists(path.join(project, rel)));
  for (const rel of stale) {
    if (hashFile(path.join(project, rel)) !== ledger.files[rel] && !force) conflicts.push(`modified: ${rel} was edited after activation`);
  }
  return { conflicts, stale, adopt };
}

function applyCodexConfig(project, policy, skipped) {
  const file = path.join(project, '.codex/config.toml');
  const text = exists(file) ? fs.readFileSync(file, 'utf8') : '';
  const body = stripBlock(text);
  if (/^\s*developer_instructions\s*=/m.test(body)) {
    skipped.push('.codex/config.toml already sets developer_instructions; policy not added');
    return null;
  }
  // Root keys must precede any TOML table, so the block goes first.
  const block = `${BLOCK_START}\ndeveloper_instructions = ${JSON.stringify(policy)}\n${BLOCK_END}\n`;
  if (git(project, 'ls-files', '--error-unmatch', '.codex/config.toml').ok) {
    if (text !== block + body) skipped.push('.codex/config.toml is tracked; policy not added');
    return null;
  }
  writeFile(file, block + body);
  setGitExclude(project, '.codex/config.toml', true);
  return { file: '.codex/config.toml', kind: 'toml-block', created: !text };
}

function stripBlock(text) {
  const start = text.indexOf(BLOCK_START);
  const end = text.indexOf(BLOCK_END);
  if (start < 0 || end < 0) return text;
  return text.slice(0, start) + text.slice(end + BLOCK_END.length).replace(/^\r?\n/, '');
}

function applyCodexHook(project, command, skipped) {
  const file = path.join(project, '.codex/hooks.json');
  const rel = '.codex/hooks.json';
  if (git(project, 'ls-files', '--error-unmatch', rel).ok) {
    skipped.push(`${rel} is tracked; machine-local RTK hook not added`);
    return null;
  }
  const existed = exists(file);
  const data = readJson(file, { hooks: {} });
  data.hooks ??= {};
  data.hooks.PreToolUse ??= [];
  const hook = { matcher: 'Bash', hooks: [{ type: 'command', command }] };
  if (!JSON.stringify(data.hooks.PreToolUse).includes(JSON.stringify(command))) data.hooks.PreToolUse.push(hook);
  writeJson(file, data);
  setGitExclude(project, rel, true);
  return { file: rel, kind: 'codex-hook', command, created: !existed };
}

// The hook holds an absolute tool path, so it must not reach a commit.
function setGitExclude(project, rel, present) {
  const res = git(project, 'rev-parse', '--git-path', 'info/exclude');
  if (!res.ok) return;
  const file = path.resolve(project, res.stdout.trim());
  const lines = (exists(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').filter((l) => l !== rel);
  if (present) lines.splice(Math.max(lines.length - 1, 0), 0, rel);
  writeFile(file, lines.join('\n'));
}

function revertEntries(project, entries, warnings) {
  for (const e of entries) {
    const file = path.join(project, e.file);
    if (!exists(file) || git(project, 'ls-files', '--error-unmatch', e.file).ok) continue;
    if (e.kind === 'toml-block') {
      const rest = stripBlock(fs.readFileSync(file, 'utf8'));
      if (rest.trim() || !e.created) fs.writeFileSync(file, rest);
      else fs.rmSync(file);
      setGitExclude(project, e.file, false);
    } else if (e.kind === 'codex-hook') {
      const data = readJson(file);
      const list = (data.hooks?.PreToolUse ?? []).filter((h) => !h.hooks?.some((x) => x.command === e.command));
      if (data.hooks?.PreToolUse) data.hooks.PreToolUse = list;
      if (!list.length) delete data.hooks?.PreToolUse;
      if (e.created && !Object.keys(data.hooks ?? {}).length && Object.keys(data).length <= 1) fs.rmSync(file);
      else writeJson(file, data);
      setGitExclude(project, e.file, false);
    } else warnings.push(`unknown entry kind ${e.kind}`);
    pruneEmptyDirs(project, e.file);
  }
}

function applyLocal(project, release, dir) {
  revertEntries(project, readLocal(project).entries, []);
  const skipped = [];
  const entries = [];
  if (release.agents.includes('codex')) {
    const policy = fs.readFileSync(path.join(dir, 'policy.md'), 'utf8');
    const cfg = applyCodexConfig(project, policy, skipped);
    if (cfg) entries.push(cfg);
    const rtk = release.tools.rtk;
    if (rtk && toolInstalled('rtk', rtk)) {
      const hook = applyCodexHook(project, `"${toolPath('rtk', rtk).replaceAll('\\', '/')}" hook codex`, skipped);
      if (hook) entries.push(hook);
    } else if (rtk) skipped.push('RTK tool not installed; Codex hook not added (run hb tools)');
  }

  setGitExclude(project, '**/.harness/local.json', true);
  writeJson(path.join(stateDir(project), 'local.json'), { entries, skipped });
  return { skipped };
}

export function syncLocal(project) {
  const id = readActive(project).release;
  if (!id) throw new Error('no active release');
  const dir = releasePath(project, id);
  if (!exists(path.join(dir, 'release.json'))) throw new Error(`release ${id} is not installed in ${project}`);
  return { id, ...applyLocal(project, readJson(path.join(dir, 'release.json')), dir) };
}

export function activate(project, id, { force = false, action = 'activate' } = {}) {
  const dir = releasePath(project, id);
  if (!exists(path.join(dir, 'release.json'))) throw new Error(`release ${id} is not installed in ${project}`);
  const release = readJson(path.join(dir, 'release.json'));
  if (treeHash(dir, walk(dir).filter((f) => f !== 'release.json' && f !== 'harness.lock.json')) !== release.content) throw new Error('release content hash mismatch');
  const ledger = readLedger(project);
  const { files: desired, reused } = desiredFiles(release, dir);
  const { conflicts, stale, adopt } = plan(project, desired, ledger, force);
  if (conflicts.length) throw new Error(`activation refused, nothing written:\n  ${conflicts.join('\n  ')}`);

  const active = readActive(project);
  writeJson(pendingFile(project), { target: id, from: active.release, action });
  writeFile(path.join(stateDir(project), '.gitignore'), HARNESS_GITIGNORE);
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
    owned[rel] = hashFile(path.join(project, rel));
  }

  const { skipped } = applyLocal(project, release, dir);

  writeJson(ledgerFile(project), { release: id, files: owned, reused });
  const history = [...active.history, { release: id, action, from: active.release, at: new Date().toISOString() }];
  writeJson(activeFile(project), { release: id, content: release.content, lockFingerprint: release.lockFingerprint, builder: release.builder, previous: active.release, history });
  fs.rmSync(pendingFile(project));
  return { id, written: desired.size - adopt.size, adopted: adopt.size, removed: stale.length, reused: Object.keys(reused).length, skipped, ignored: ignoredPaths(project, Object.keys(owned)) };
}

// Worktrees hold tracked files only, so ignored surfaces would be missing from runs.
function ignoredPaths(project, rels) {
  if (!git(project, 'rev-parse', '--git-dir').ok) return [];
  const roots = [...new Set(rels.map((r) => OWN_ROOTS(r)).filter(Boolean))];
  return roots.filter((r) => git(project, 'check-ignore', '-q', `${r}/x`).ok);
}

export function install(project, releaseDir, { activateNow = true, force = false } = {}) {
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
    const installed = readJson(path.join(dest, 'release.json'));
    if (treeHash(dest, walk(dest).filter((f) => f !== 'release.json' && f !== 'harness.lock.json')) !== installed.content) throw new Error('release content hash mismatch');
    return { id: release.id, activated: true, noop: true };
  }
  return { ...activate(project, release.id, { force }), activated: true };
}

export function rollback(project, { to, force = false } = {}) {
  const active = readActive(project);
  const target = to ?? active.previous;
  if (!target) throw new Error('no previous release recorded');
  return activate(project, target, { force, action: 'rollback' });
}

export function uninstall(project) {
  const ledger = readLedger(project);
  const kept = [];
  for (const [rel, hash] of Object.entries(ledger.files)) {
    const file = path.join(project, rel);
    if (!exists(file)) continue;
    if (hashFile(file) !== hash) { kept.push(rel); continue; }
    fs.rmSync(file);
    pruneEmptyDirs(project, rel);
  }
  revertEntries(project, readLocal(project).entries, kept);
  fs.rmSync(stateDir(project), { recursive: true, force: true });
  return { removed: Object.keys(ledger.files).length - kept.length, kept };
}

// Differences between the ledger and the project; empty means no drift.
export function verify(project) {
  const ledger = readLedger(project);
  const problems = [];
  for (const [rel, hash] of Object.entries(ledger.files)) {
    const file = path.join(project, rel);
    if (!exists(file)) problems.push(`missing: ${rel}`);
    else if (hashFile(file) !== hash) problems.push(`modified: ${rel}`);
  }
  if (exists(pendingFile(project))) problems.push(`interrupted activation: ${readJson(pendingFile(project)).target}`);
  return problems;
}
