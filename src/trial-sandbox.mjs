import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { treeHash, walk } from './util.mjs';
import { isDeepStrictEqual } from 'node:util';
import { spawn } from 'node:child_process';
import { lockFingerprint, resolveComponent } from './resolve.mjs';
import { parseGitRef } from './manifest.mjs';
import { GUIDE_DIR } from './guide.mjs';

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
    if (entry.tag || source.constraint) await verifyTag(ref, source, entry, env);
    else if (!/^[0-9a-f]{40}$/.test(entry.commit ?? '')) throw new Error(`sandbox: invalid base commit for ${ref}`);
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
    // A release does not carry its manifest: only a project build directory identifies its source project.
    const candidatePath = path.resolve(candidate);
    const buildDir = path.dirname(candidatePath);
    if (path.basename(buildDir) !== 'build' || path.basename(path.dirname(buildDir)) !== '.harness') {
      throw new Error('sandbox: candidate must be in its original project .harness/build directory');
    }
    const parentProject = path.dirname(path.dirname(buildDir));
    let parentLock;
    try {
      await fs.access(path.join(parentProject, 'harness.json'));
      parentLock = JSON.parse(await fs.readFile(path.join(parentProject, 'harness.lock.json'), 'utf8'));
    } catch (error) { throw new Error(`sandbox: candidate project manifest or lock unavailable: ${error.message}`); }
    if (!isDeepStrictEqual(parentLock, lock)) throw new Error('sandbox: candidate project lock mismatch');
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
  await fs.rm(sandbox.root, { recursive: true, force: true });
}
