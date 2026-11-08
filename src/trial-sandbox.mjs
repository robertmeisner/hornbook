import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { treeHash, walk, git } from './util.mjs';
import { builderIdentity } from './build.mjs';
import { isDeepStrictEqual } from 'node:util';
import { lockFingerprint, resolveComponent } from './resolve.mjs';
import { loadManifest } from './manifest.mjs';
import { GUIDE_DIR } from './guide.mjs';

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
      const head = git(source, 'rev-parse', 'HEAD');
      const clean = head.ok && git(source, 'status', '--porcelain', '--', 'bin', 'src', 'package.json').stdout.trim() === '';
      sourceIdentity = { version, fingerprint: treeHash(source, files), revision: clean ? head.stdout.trim() : null };
    } catch (error) { throw new Error(`sandbox: cannot identify source builder: ${error.message}`); }
    if (!isDeepStrictEqual(sourceIdentity, release.builder) || !isDeepStrictEqual(sourceIdentity, builderIdentity())) {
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
    const manifest = loadManifest(parentProject);
    for (const [id, component] of Object.entries(manifest.components)) {
      if (component.source.type !== 'local') continue;
      const actual = await resolveComponent(id, component);
      if (!isDeepStrictEqual(actual, lock.components[id])) {
        throw new Error(`sandbox: local component ${id} does not match candidate lock`);
      }
    }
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
