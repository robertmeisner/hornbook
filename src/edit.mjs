import fs from 'node:fs';
import path from 'node:path';
import { MANIFEST, readProjectManifest, writeProjectManifest } from './manifest.mjs';
import { readActive, releasePath, workflowSkillRoute } from './project.mjs';
import { exists, git, readJson, run, storeDir, writeJson, sha256 } from './util.mjs';

function detectChecks(dir) {
  const checks = {};
  const pkg = path.join(dir, 'package.json');
  if (exists(pkg)) {
    const scripts = readJson(pkg).scripts ?? {};
    for (const s of ['lint', 'typecheck', 'test']) if (scripts[s]) checks[s] = `npm run ${s}`;
  }
  if (exists(path.join(dir, 'pyproject.toml'))) checks.test ??= 'python -m pytest -q';
  if (exists(path.join(dir, 'Cargo.toml'))) checks.test ??= 'cargo test --quiet';
  if (exists(path.join(dir, 'go.mod'))) checks.test ??= 'go test ./...';
  return checks;
}

function addLocalRemote(dir) {
  if (git(dir, 'remote', 'get-url', 'origin').ok) return null;
  const bare = path.join(storeDir(), 'remotes', `${path.basename(dir)}-${sha256(path.resolve(dir)).slice(0, 8)}.git`);
  const branch = git(dir, 'branch', '--show-current').stdout.trim();
  if (!exists(bare)) {
    fs.mkdirSync(bare, { recursive: true });
    run('git', ['init', '-q', '--bare', '-b', branch, bare]);
  }
  run('git', ['remote', 'add', 'origin', bare], { cwd: dir });
  // Archon needs origin/HEAD to pick a worktree base.
  if (git(dir, 'push', '-q', '-u', 'origin', branch).ok) git(dir, 'remote', 'set-head', 'origin', branch);
  return bare;
}

export function initProject(dir, { localRemote } = {}) {
  const file = path.join(dir, MANIFEST);
  const remote = localRemote ? addLocalRemote(dir) : null;
  if (exists(file)) return { manifest: 'exists', remote };
  const name = path.basename(dir).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const checks = detectChecks(dir);
  writeJson(file, { name, version: '0.1.0', extends: 'hb:default', checks });
  return { manifest: 'created', checks, remote };
}

export function addComponent(dir, id, kind, { git: repo, local, path: sub }) {
  const m = readProjectManifest(dir);
  m.components ??= {};
  if (m.components[id]) throw new Error(`component ${id} already exists`);
  if (!repo === !local) throw new Error('give exactly one of --git or --local');
  m.components[id] = { kind, source: repo ? { type: 'git', repo, ...(sub && { path: sub }) } : { type: 'local', path: local } };
  writeProjectManifest(dir, m);
}

// The release record whose skills say what the workflows require: the candidate for the current version, left by a
// failed apply, else the active release. Reading it resolves no component content and makes no request.
function releaseRecord(dir, m) {
  const candidate = path.join(dir, '.harness/build', `${m.name}-${m.version}`, 'release.json');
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
