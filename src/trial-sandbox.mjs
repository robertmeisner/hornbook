import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { treeHash, walk } from './util.mjs';
import { isDeepStrictEqual } from 'node:util';
import { spawn } from 'node:child_process';
import { lockFingerprint, resolveComponent } from './resolve.mjs';
import { parseGitRef } from './manifest.mjs';
import { GUIDE_DIR } from './guide.mjs';
import { pathToFileURL } from 'node:url';

const execFileAsync = (command, args, options) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { ...options, windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.on('error', reject);
  child.on('close', code => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${command} exited ${code}: ${stderr}`)));
});

async function verifyTag(id, source, entry, env) {
  if (!entry?.tag || !/^[0-9a-f]{40}$/.test(entry.commit ?? '')) {
    throw new Error(`sandbox: ${id} has no locked tag or commit`);
  }
  const url = source.url ?? `https://github.com/${source.repo}`;
  let stdout;
  try {
    ({ stdout } = await execFileAsync('git', ['ls-remote', '--tags', url, `refs/tags/${entry.tag}`, `refs/tags/${entry.tag}^{}`], { env, windowsHide: true }));
  } catch (error) { throw new Error(`sandbox: cannot verify tag for ${id}: ${error.message}`, { cause: error }); }
  const refs = new Map(stdout.trim().split('\n').filter(Boolean).map(line => line.split(/\s+/).reverse()));
  const actual = refs.get(`refs/tags/${entry.tag}^{}`) ?? refs.get(`refs/tags/${entry.tag}`);
  if (actual !== entry.commit) throw new Error(`sandbox: tag mismatch for ${id}`);
}

async function verifyBases(lock, env) {
  for (const [ref, entry] of Object.entries(lock.bases ?? {})) {
    const source = parseGitRef(ref.slice(4));
    if (!entry?.tag) throw new Error(`sandbox: base ${ref} has no locked tag`);
    await verifyTag(ref, source, entry, env);
  }
}

async function verifyRemotePins(manifest, lock, env) {
  for (const [id, component] of Object.entries(manifest.components)) {
    if (component.source.type === 'local') continue;
    const entry = lock.components[id];
    if (!entry) throw new Error(`sandbox: missing lock entry for ${id}`);
    const source = Object.fromEntries(['type', 'repo', 'url', 'path', 'constraint', 'commit'].filter(key => component.source[key] !== undefined).map(key => [key, component.source[key]]));
    if (!isDeepStrictEqual(source, entry.source)) throw new Error(`sandbox: source mismatch for ${id}`);
    if (component.source.commit) {
      if (!/^[0-9a-f]{40}$/.test(component.source.commit) || entry.commit !== component.source.commit || entry.tag) throw new Error(`sandbox: commit mismatch for ${id}`);
      continue;
    }
    await verifyTag(id, component.source, entry, env);
    if (component.kind !== 'tool') continue;
    const url = component.source.url ?? `https://github.com/${component.source.repo}`;
    let sums;
    try {
      const response = await fetch(`${url}/releases/download/${entry.tag}/${component.checksums ?? 'checksums.txt'}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      sums = await response.text();
    } catch (error) { throw new Error(`sandbox: cannot verify checksums for ${id}: ${error.message}`, { cause: error }); }
    if (!isDeepStrictEqual(Object.keys(entry.assets ?? {}).sort(), Object.keys(component.assets ?? {}).sort())) throw new Error(`sandbox: asset mismatch for ${id}`);
    for (const [platform, name] of Object.entries(component.assets)) {
      const matches = sums.split('\n').map(line => line.trim().split(/\s+\*?/)).filter(parts => parts[1] === name);
      const asset = entry.assets[platform];
      if (asset?.name !== name || !/^[0-9a-f]{64}$/.test(asset.sha256 ?? '') || matches.length !== 1 || matches[0][0] !== asset.sha256) {
        throw new Error(`sandbox: checksum mismatch for ${id} ${name}`);
      }
    }
  }
}

async function rebuildCandidate({ root, source, parentProject, candidate, manifest, release, lock, env }) {
  const mirror = path.join(root, 'scratch');
  const mapped = file => path.join(mirror, path.resolve(file).slice(path.parse(path.resolve(file)).root.length));
  const copied = new Set();
  async function copyLayer(file) {
    file = path.resolve(file);
    if (copied.has(file)) return;
    copied.add(file);
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    const dest = mapped(file);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    if (raw.extends && !raw.extends.startsWith('hb:') && !raw.extends.startsWith('git:')) {
      let base = path.resolve(path.dirname(file), raw.extends);
      if ((await fs.stat(base)).isDirectory()) base = path.join(base, 'harness.json');
      await copyLayer(base);
      if (path.isAbsolute(raw.extends)) raw.extends = path.relative(path.dirname(dest), mapped(base));
    }
    await fs.writeFile(dest, JSON.stringify(raw));
  }
  await copyLayer(path.join(parentProject, 'harness.json'));
  for (const component of Object.values(manifest.components)) {
    if (component.source.type !== 'local') continue;
    if (path.isAbsolute(component.source.path)) throw new Error('sandbox: absolute local component cannot be copied safely');
    const from = path.resolve(component.source.baseDir, component.source.path);
    if (from === path.parse(from).root) throw new Error('sandbox: refusing to copy a filesystem root');
    await fs.mkdir(path.dirname(mapped(from)), { recursive: true });
    await fs.cp(from, mapped(from), { recursive: true });
  }
  const project = mapped(parentProject);
  await fs.copyFile(path.join(parentProject, 'harness.lock.json'), path.join(project, 'harness.lock.json'));
  try { await fs.copyFile(path.join(parentProject, 'workflow-models.yaml'), path.join(project, 'workflow-models.yaml')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const moduleUrl = pathToFileURL(path.join(path.resolve(source), 'src/build.mjs')).href;
  const output = path.join(root, 'scratch-build');
  const script = `import { buildRelease } from ${JSON.stringify(moduleUrl)}; const result = await buildRelease(process.argv[1], { outDir: process.argv[2], recovery: true }); process.stdout.write(JSON.stringify(result))`;
  let result;
  try {
    result = JSON.parse((await execFileAsync(process.execPath, ['--input-type=module', '-e', script, project, output], { env })).stdout);
  } catch (error) { throw new Error(`sandbox: candidate scratch rebuild failed: ${error.message}`, { cause: error }); }
  const rebuilt = JSON.parse(await fs.readFile(path.join(result.dir, 'release.json'), 'utf8'));
  const rebuiltLock = JSON.parse(await fs.readFile(path.join(result.dir, 'harness.lock.json'), 'utf8'));
  const builtInGuide = rebuilt.skills?.['hb-guide'] && !rebuilt.skills['hb-guide'].component;
  const files = walk(result.dir).filter(f => f !== 'release.json' && f !== 'harness.lock.json' && !(builtInGuide && f.startsWith(GUIDE_DIR)));
  const guide = path.join(GUIDE_DIR, 'SKILL.md');
  const normalizeGuide = text => text.replace(/(### Project checks\n\n)([\s\S]*?)(\n### Backlog and task roles)/, (_, before, checks, after) => before + checks.trimEnd().split('\n').sort().join('\n') + '\n' + after);
  const guideMatches = !builtInGuide || normalizeGuide(await fs.readFile(path.join(result.dir, guide), 'utf8')) === normalizeGuide(await fs.readFile(path.join(candidate, guide), 'utf8'));
  if (!guideMatches || treeHash(result.dir, files) !== rebuilt.content || !isDeepStrictEqual(rebuiltLock, lock) || !isDeepStrictEqual(rebuilt, release)) {
    throw new Error('sandbox: candidate scratch rebuild metadata or lock mismatch');
  }
}

/**
 * Prepare one trial participant. Capture evidence outside root before awaiting
 * cleanupSandbox. Candidate must be a release directory; source must be the
 * matching builder checkout. Setup rejects until release verification and
 * ledger seeding are implemented, so a caller cannot start an unverified arm.
 */
export async function setupSandbox({ candidate, source, fixture, scenario, arm, tempRoot } = {}) {
  for (const [name, value] of Object.entries({ candidate, source, fixture, scenario, arm })) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`sandbox: ${name} is required`);
  }
  for (const [name, value] of Object.entries({ candidate, source, fixture })) {
    let stat;
    try { stat = await fs.stat(value); } catch (error) { throw new Error(`sandbox: ${name} is unavailable: ${error.message}`); }
    if (!stat.isDirectory()) throw new Error(`sandbox: ${name} must be a directory`);
  }
  let root;
  try { root = await fs.mkdtemp(path.join(path.resolve(tempRoot ?? os.tmpdir()), 'hb-trial-')); }
  catch (error) { throw new Error(`sandbox: cannot create temporary root: ${error.message}`, { cause: error }); }
  try {
    const env = { ...process.env, HOME: path.join(root, 'home'), HB_HOME: path.join(root, 'hb-home'), ARCHON_HOME: path.join(root, 'archon-home') };
    await Promise.all([env.HOME, env.HB_HOME, env.ARCHON_HOME].map(dir => fs.mkdir(dir, { recursive: true })));
    let release, lock;
    try {
      release = JSON.parse(await fs.readFile(path.join(candidate, 'release.json'), 'utf8'));
      lock = JSON.parse(await fs.readFile(path.join(candidate, 'harness.lock.json'), 'utf8'));
    } catch (error) { throw new Error(`sandbox: cannot read candidate release and lock: ${error.message}`); }
    if (!lock.components || lock.fingerprint !== lockFingerprint(lock.components, lock.bases) || release.lockFingerprint !== lock.fingerprint) {
      throw new Error('sandbox: candidate lock fingerprint mismatch');
    }
    const builtInGuide = release.skills?.['hb-guide'] && !release.skills['hb-guide'].component;
    const files = walk(candidate).filter(f => f !== 'release.json' && f !== 'harness.lock.json' && !(builtInGuide && f.startsWith(GUIDE_DIR)));
    if (treeHash(candidate, files) !== release.content) throw new Error('sandbox: candidate release content mismatch');
    let sourceIdentity;
    try {
      const version = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8')).version;
      const files = walk(source).filter(f => /^(bin|src)\/|^package\.json$/.test(f));
      let revision = null;
      try {
        const head = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: source, env, windowsHide: true });
        const status = await execFileAsync('git', ['status', '--porcelain', '--', 'bin', 'src', 'package.json'], { cwd: source, env, windowsHide: true });
        if (!status.stdout.trim()) revision = head.stdout.trim();
      } catch {}
      sourceIdentity = { version, fingerprint: treeHash(source, files), revision };
    } catch (error) { throw new Error(`sandbox: cannot identify source builder: ${error.message}`); }
    const builderUrl = new URL('./build.mjs', import.meta.url).href;
    const identityScript = `import { builderIdentity } from ${JSON.stringify(builderUrl)}; process.stdout.write(JSON.stringify(builderIdentity()))`;
    const runningIdentity = JSON.parse((await execFileAsync(process.execPath, ['--input-type=module', '-e', identityScript], { env, windowsHide: true })).stdout);
    if (!isDeepStrictEqual(sourceIdentity, release.builder) || !isDeepStrictEqual(sourceIdentity, runningIdentity)) {
      throw new Error('sandbox: candidate, source and running builder identities differ');
    }
    // An external release uses the supplied checkout's manifest and matching lock.
    const candidatePath = path.resolve(candidate);
    const buildDir = path.dirname(candidatePath);
    const inBuildDir = path.basename(buildDir) === 'build' && path.basename(path.dirname(buildDir)) === '.harness';
    const parentProject = inBuildDir ? path.dirname(path.dirname(buildDir)) : path.resolve(source);
    let parentLock;
    try {
      await fs.access(path.join(parentProject, 'harness.json'));
      parentLock = JSON.parse(await fs.readFile(path.join(parentProject, 'harness.lock.json'), 'utf8'));
    } catch (error) { throw new Error(`sandbox: candidate project manifest or lock unavailable: ${error.message}`); }
    if (!isDeepStrictEqual(parentLock, lock)) throw new Error('sandbox: candidate original project or source checkout lock mismatch');
    await verifyBases(lock, env);
    let manifest;
    try {
      const moduleUrl = new URL('./manifest.mjs', import.meta.url).href;
      const script = `import { loadManifest } from ${JSON.stringify(moduleUrl)}; process.stdout.write(JSON.stringify(loadManifest(process.argv[1])))`;
      const result = await execFileAsync(process.execPath, ['--input-type=module', '-e', script, parentProject], { env, windowsHide: true });
      manifest = JSON.parse(result.stdout);
    } catch (error) { throw new Error(`sandbox: cannot load candidate manifest: ${error.message}`, { cause: error }); }
    if (!isDeepStrictEqual(Object.keys(manifest.components).sort(), Object.keys(lock.components).sort())) {
      throw new Error('sandbox: candidate lock components do not match manifest');
    }
    for (const [id, component] of Object.entries(manifest.components)) {
      if (component.source.type !== 'local') continue;
      const actual = await resolveComponent(id, component);
      if (!isDeepStrictEqual(actual, lock.components[id])) {
        throw new Error(`sandbox: local component ${id} does not match candidate lock`);
      }
    }
    await verifyRemotePins(manifest, lock, env);
    let scenarios;
    try { scenarios = JSON.parse(await fs.readFile(path.join(fixture, 'scenarios.json'), 'utf8')); }
    catch (error) { throw new Error(`sandbox: cannot read fixture scenarios: ${error.message}`); }
    if (scenarios.version !== 3 || !Array.isArray(scenarios.scenarios)) {
      throw new Error('sandbox: unsupported fixture scenarios');
    }
    const selected = scenarios.scenarios.find(entry => entry.id === scenario);
    if (!selected || !['claude', 'codex'].includes(arm) || selected.actors?.[arm] !== `${arm}:shop-arm`) {
      throw new Error('sandbox: unknown scenario or arm');
    }
    await rebuildCandidate({ root, source, parentProject, candidate, manifest, release, lock, env });
    throw new Error('sandbox: candidate rebuild, derivation and ledger seeding are not implemented');
  } catch (error) {
    try { await fs.rm(root, { recursive: true, force: true }); }
    catch (cleanup) { throw new AggregateError([error, cleanup], `sandbox setup failed and cleanup failed: ${cleanup.message}`); }
    throw error;
  }
}

/** Remove a sandbox after its evidence has been captured outside its root. */
export async function cleanupSandbox(sandbox) {
  if (!sandbox || typeof sandbox.root !== 'string' || !path.isAbsolute(sandbox.root)) {
    throw new Error('sandbox: an absolute root is required for cleanup');
  }
  if (path.resolve(sandbox.root) === path.parse(path.resolve(sandbox.root)).root) {
    throw new Error('sandbox: refusing to remove a filesystem root');
  }
  const relative = path.relative(path.resolve(sandbox.root), process.cwd());
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('sandbox: refusing to remove the current working directory or its ancestor');
  }
  await fs.rm(sandbox.root, { recursive: true, force: true });
}
