import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { treeHash, walk } from './util.mjs';
import { copyFolder } from './copy-folder.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { isDeepStrictEqual } from 'node:util';
import { spawn } from 'node:child_process';
import { checkSourceUrl, lockFingerprint, resolveComponent } from './resolve.mjs';
import { parseGitRef } from './manifest.mjs';
import { baseManifestPath, lockName, lockPath, manifestPath, RELEASE_LOCK, STATE_DIRS, statePath } from './names.mjs';
import { GUIDE_DIR } from './guide.mjs';
import { isLicenceFile } from './licences.mjs';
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
    // This check spawns git too, so it takes the same download-address rule the build does.
    checkSourceUrl(id, component.source);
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
      if (asset?.name !== name || !/^[0-9a-f]{64}$/.test(asset.sha256 ?? '') || matches.length !== 1 || matches[0].length !== 2 || matches[0][0] !== asset.sha256) {
        throw new Error(`sandbox: checksum mismatch for ${id} ${name}`);
      }
    }
  }
}

// What differs between the scratch rebuild in `dir` and the candidate, by name: its files (content), guide, lock or a field of
// release.json; an empty list is the same release. The guide's project checks may be listed in another order. Exported so a
// test can compare many differences without a build for each.
export async function releaseDifferences(dir, { candidate, release, lock }) {
  const rebuilt = JSON.parse(await fs.readFile(path.join(dir, 'release.json'), 'utf8'));
  const rebuiltLock = JSON.parse(await fs.readFile(path.join(dir, RELEASE_LOCK), 'utf8'));
  const builtInGuide = rebuilt.skills?.['hb-guide'] && !rebuilt.skills['hb-guide'].component;
  const files = walk(dir).filter(f => f !== 'release.json' && f !== RELEASE_LOCK && !isLicenceFile(f) && !(builtInGuide && f.startsWith(GUIDE_DIR)));
  const guide = path.join(GUIDE_DIR, 'SKILL.md');
  const normalizeGuide = text => text.replace(/(### Project checks\n\n)([\s\S]*?)(\n### Backlog and task roles)/, (_, before, checks, after) => before + checks.trimEnd().split('\n').sort().join('\n') + '\n' + after);
  let guideMatches = true;
  if (builtInGuide) {
    const rebuiltGuide = path.join(dir, GUIDE_DIR), candidateGuide = path.join(candidate, GUIDE_DIR);
    const rebuiltFiles = walk(rebuiltGuide, new Set()), candidateFiles = walk(candidateGuide, new Set());
    guideMatches = isDeepStrictEqual(rebuiltFiles, candidateFiles) && rebuiltFiles.includes('SKILL.md') &&
      treeHash(rebuiltGuide, rebuiltFiles.filter(f => f !== 'SKILL.md')) === treeHash(candidateGuide, candidateFiles.filter(f => f !== 'SKILL.md')) &&
      normalizeGuide(await fs.readFile(path.join(dir, guide), 'utf8')) === normalizeGuide(await fs.readFile(path.join(candidate, guide), 'utf8'));
  }
  const fields = [...new Set([...Object.keys(rebuilt), ...Object.keys(release)])].filter((key) => !isDeepStrictEqual(rebuilt[key], release[key]));
  return [
    ...(treeHash(dir, files) === rebuilt.content ? [] : ['content']),
    ...(guideMatches ? [] : ['guide']),
    ...(isDeepStrictEqual(rebuiltLock, lock) ? [] : ['lock']),
    ...fields.map((key) => `release.json ${key}`),
  ];
}

async function rebuildCandidate({ root, source, parentProject, candidate, manifest, release, lock, env }) {
  const mirror = path.join(root, 'scratch');
  const mapped = file => path.join(mirror, path.resolve(file).slice(path.parse(path.resolve(file)).root.length));
  // The rebuilt manifest is built by `source`, so an absolute path already inside that checkout still resolves.
  const builder = path.resolve(source);
  const inBuilder = (file) => {
    const rel = path.relative(builder, path.resolve(file));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  const copied = new Set();
  const absolutePaths = [];
  async function copyLayer(file) {
    file = path.resolve(file);
    if (copied.has(file)) return;
    copied.add(file);
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    const dest = mapped(file);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    if (raw.extends && !raw.extends.startsWith('git:')) {
      const builtIn = raw.extends.startsWith('hb:');
      let base = builtIn ? path.resolve(source, 'profiles', raw.extends.slice(3)) : path.resolve(path.dirname(file), raw.extends);
      if ((await fs.stat(base)).isDirectory()) base = baseManifestPath(base) ?? base;
      await copyLayer(base);
      if (builtIn || path.isAbsolute(raw.extends)) raw.extends = path.relative(path.dirname(dest), mapped(base));
    }
    for (const [id, component] of Object.entries(raw.components ?? {})) {
      if (component?.source?.type === 'local' && path.isAbsolute(component.source.path) && !inBuilder(component.source.path)) {
        absolutePaths.push({ dest, id, from: component.source.path });
      }
    }
    await fs.writeFile(dest, JSON.stringify(raw));
  }
  await copyLayer(manifestPath(parentProject));
  for (const component of Object.values(manifest.components)) {
    if (component.source.type !== 'local') continue;
    const from = path.resolve(component.source.baseDir, component.source.path);
    // A relative path in the copy resolves inside the mirror and needs its copy; an absolute path inside the builder
    // keeps pointing at the builder own checkout, so nothing is copied or rewritten for it.
    if (path.isAbsolute(component.source.path) && inBuilder(from)) continue;
    if (from === path.parse(from).root) throw new Error('sandbox: refusing to copy a filesystem root');
    await fs.mkdir(path.dirname(mapped(from)), { recursive: true });
    copyFolder(from, mapped(from));
  }
  const project = mapped(parentProject);
  await fs.copyFile(lockPath(parentProject), path.join(project, lockName(parentProject)));
  try { await fs.copyFile(path.join(parentProject, 'workflow-models.yaml'), path.join(project, 'workflow-models.yaml')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  // An absolute local path outside the builder names the original tree; point it at the mirrored copy before the
  // rebuild, so the scratch project reads only inside itself. The fingerprint hashes the component trees, not paths.
  for (const { dest, id, from } of absolutePaths) {
    const layer = JSON.parse(await fs.readFile(dest, 'utf8'));
    const relative = path.relative(path.dirname(dest), mapped(from));
    layer.components[id].source.path = relative;
    await fs.writeFile(dest, JSON.stringify(layer));
    if (lock.components[id]?.source?.path === from) lock.components[id].source.path = relative;
  }
  if (absolutePaths.length) {
    lock.fingerprint = lockFingerprint(lock.components, lock.bases);
    await fs.writeFile(lockPath(project), JSON.stringify(lock));
  }
  const moduleUrl = pathToFileURL(path.join(path.resolve(source), 'src/build.mjs')).href;
  const output = path.join(root, 'scratch-build');
  // The candidate's own step caps (DH-1051): the scratch project mirrors no runs, so deriving there would record none and
  // the rebuilt release would differ from the candidate. A candidate built before derived caps has none and adds no key.
  // The layers are the original project's (DH-2866): in the mirror the shipped harness is a folder like any other.
  // So are the places of its policy lines (DH-2911): the mirror writes the manifests on one line.
  const script = `import { buildRelease } from ${JSON.stringify(moduleUrl)}; const result = await buildRelease(process.argv[1], { outDir: process.argv[2], recovery: true, stepCaps: ${JSON.stringify(release.stepCaps ?? null)}, layers: ${JSON.stringify(manifest.layers ?? null)}, policySources: ${JSON.stringify(manifest.policySources)} }); process.stdout.write(JSON.stringify(result))`;
  let result;
  try {
    result = JSON.parse((await execFileAsync(process.execPath, ['--input-type=module', '-e', script, project, output], { env, ...startEnv(env) })).stdout);
  } catch (error) { throw new Error(`sandbox: candidate scratch rebuild failed: ${error.message}`, { cause: error }); }
  const differences = await releaseDifferences(result.dir, { candidate, release, lock });
  if (differences.length) throw new Error(`sandbox: candidate scratch rebuild metadata or lock mismatch: ${differences.join(', ')}`);
  return project;
}

async function prepareProject({ root, source, fixture, manifest, lock, parentProject, env, arm, selected }) {
  const project = path.join(root, 'project');
  const origin = path.join(root, 'origin.git');
  copyFolder(fixture, project);
  const git = (...args) => execFileAsync('git', args, { cwd: project, env });
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'Trial setup');
  await git('config', 'user.email', 'trial@example.invalid');
  await git('add', '-A');
  await git('commit', '-qm', 'Initial trial fixture');
  await execFileAsync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env });
  await git('remote', 'add', 'origin', origin);
  await git('push', '-q', '-u', 'origin', 'main');

  const workflow = path.join(project, 'workflows', 'planted-gate', 'planted-gate.yaml');
  await fs.mkdir(path.dirname(workflow), { recursive: true });
  const template = await fs.readFile(path.join(project, 'workflows', 'planted-gate.yaml.template'), 'utf8');
  await fs.writeFile(workflow, template.replaceAll('{{provider}}', arm));
  if (manifest.components['trial-workflows']) throw new Error('sandbox: trial-workflows component already exists');
  await fs.writeFile(manifestPath(project), JSON.stringify({
    extends: manifestPath(parentProject), name: `${manifest.name}-trial`,
    components: { 'trial-workflows': { kind: 'workflows', source: { type: 'local', path: 'workflows' } } },
  }, null, 2));
  await fs.writeFile(lockPath(project), JSON.stringify(lock));
  await fs.rm(path.join(project, 'workflow-models.yaml'), { force: true });
  try { await fs.copyFile(path.join(parentProject, 'workflow-models.yaml'), path.join(project, 'workflow-models.yaml')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const buildUrl = pathToFileURL(path.join(path.resolve(source), 'src/build.mjs')).href;
  const projectUrl = pathToFileURL(path.join(path.resolve(source), 'src/project.mjs')).href;
  const script = `import { buildRelease } from ${JSON.stringify(buildUrl)}; import { install } from ${JSON.stringify(projectUrl)}; const r = await buildRelease(process.argv[1]); install(process.argv[1], r.dir); process.stdout.write(JSON.stringify(r))`;
  const result = JSON.parse((await execFileAsync(process.execPath, ['--input-type=module', '-e', script, project], { cwd: project, env, ...startEnv(env) })).stdout);
  const derived = JSON.parse(await fs.readFile(path.join(result.dir, 'release.json'), 'utf8'));
  const taskScript = statePath(project, 'bin', 'task.mjs');
  const task = (args, as = 'claude:trial-setup', extraEnv = {}) => execFileAsync(process.execPath, [taskScript, ...args, '--as', as], { cwd: project, env: { ...env, HB_ACTOR: '', HB_SESSION: '', ...extraEnv }, ...startEnv({ ...env, HB_ACTOR: '', HB_SESSION: '', ...extraEnv }) });
  await task(['init', '--prefix', 'SHOP']);
  const tasks = JSON.parse(await fs.readFile(path.join(fixture, 'tasks.json'), 'utf8'));
  const count = Math.max(3, Number(selected.task?.split('-')[1]));
  if (!Array.isArray(tasks) || !Number.isInteger(count) || count > tasks.length) throw new Error('sandbox: invalid fixture tasks');
  const seeded = tasks.filter((t, index) => index < 3 || t.id === selected.task);
  if (selected.task === 'SHOP-5') {
    // The ledger's sparse-ID import starts at IDEA; READY still requires real gates.
    const file = path.join(root, 'fixture-tasks.md');
    await fs.writeFile(file, seeded.map(t => `## ${t.id}: ${t.title}\n\n**Outcome:** ${t.description}\n`).join('\n'));
    await task(['migrate', file, ...seeded.flatMap(t => ['--stage', `${t.id}=IDEA`])]);
  }
  for (const t of seeded) {
    if (selected.task !== 'SHOP-5') await task(['new', t.title, '--description', t.description]);
    const dir = path.join(project, 'backlog', 'tasks');
    const file = (await fs.readdir(dir)).find(name => name.toLowerCase().startsWith(`${t.id.toLowerCase()} - `));
    if (!file) throw new Error(`sandbox: task ${t.id} was not created`);
    const taskFile = path.join(dir, file);
    let text = await fs.readFile(taskFile, 'utf8');
    const fields = { po: t.po, owner: t.owner, coordinator: 'claude:trial-setup', implementer: t.implementer, baseline: t.baseline, integration: t.integration, environment: 'local', permissions: 'none' };
    for (const [key, value] of Object.entries(fields)) text = text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`);
    text = text.replace(/^paths:.*$/m, 'paths: [.]');
    const body = (marker, content) => `<!-- ${marker}:BEGIN -->\n${content}\n<!-- ${marker}:END -->`;
    text = text.replace(/\n## [\s\S]*$/, '\n') + [
      `## Description\n\n${body('SECTION:DESCRIPTION', t.description)}`,
      `## Scope\n\n${body('SECTION:HB_SCOPE', t.description)}`,
      `## Excluded\n\n${body('SECTION:HB_EXCLUDED', 'Other changes.')}`,
      `## Acceptance Criteria\n\n${body('AC', '- [ ] #1 Complete the described task.')}`,
      `## Definition of Done\n\n${body('DOD', '- [ ] #1 Verify the result.')}`,
      `## Implementation Plan\n\n${body('SECTION:PLAN', '1. Complete the described task.')}`,
    ].join('\n\n') + '\n';
    await fs.writeFile(taskFile, text);
    await task(['save', t.id]);
    if (t.id === selected.task) await task(['delegate', t.id, '--role', 'po', '--delegate', `${arm}:shop-arm`, '--channel', 'fixture PO decisions'], 'human:shop-po');
    if (t.startingState.stage === 'READY') {
      const grill = path.join(root, 'grill.json');
      await fs.writeFile(grill, JSON.stringify({ findings: [] }));
      await task(['record', t.id, 'grill', '--file', grill], 'claude:reviewer', { HB_SESSION: 'review' });
      await task(['ready', t.id, '--channel', 'fixture READY'], t.id === selected.task ? `${arm}:shop-arm` : 'human:shop-po');
    }
  }
  if (selected.id === 'deliver') {
    const next = JSON.parse((await task(['next', '--parallel', '1', '--json'], `${arm}:shop-arm`)).stdout);
    if (next.tasks[0]?.id !== 'SHOP-1') throw new Error('sandbox: SHOP-1 is not the next task');
  }
  await git('add', '-A');
  await git('commit', '-qm', 'Activate trial harness');
  await git('push', '-q', 'origin', 'main', 'hb/backlog');
  return { project, origin, derived: { id: derived.id, content: derived.content, builder: derived.builder } };
}

// The source builder's identity: version, code fingerprints and HEAD when its code is committed. The status check takes
// no optional git lock, so a check stopped mid-way leaves no .git/index.lock in a shared hb clone.
export async function sourceBuilderIdentity(source, env) {
  const version = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8')).version;
  const files = walk(source).filter(f => /^(bin|src)\/|^package\.json$/.test(f));
  const hostFiles = walk(source).filter(f => /^(bin|src|components\/backlog\/lib)\/|^package\.json$/.test(f));
  let revision = null;
  try {
    const head = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: source, env, windowsHide: true });
    const status = await execFileAsync('git', ['--no-optional-locks', 'status', '--porcelain', '--', 'bin', 'src', 'package.json', 'components/backlog/lib'], { cwd: source, env, windowsHide: true });
    if (!status.stdout.trim()) revision = head.stdout.trim();
  } catch {}
  return { version, fingerprint: treeHash(source, files), hostFingerprint: treeHash(source, hostFiles), revision };
}

/**
 * Prepare one trial participant. Capture evidence outside root before awaiting
 * cleanupSandbox. Candidate must be a release directory; source must be the
 * matching builder checkout. Returns root, project, origin, isolated env, and
 * parent and derived identities. SHOP-5 uses an IDEA migration receipt before
 * real gates; live trial integration remains unverified.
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
  try {
    await fs.lstat(path.join(fixture, '.git'));
    throw new Error('sandbox: fixture must not contain .git');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let root;
  try { root = await fs.mkdtemp(path.join(path.resolve(tempRoot ?? os.tmpdir()), 'hb-trial-')); }
  catch (error) { throw new Error(`sandbox: cannot create temporary root: ${error.message}`, { cause: error }); }
  try {
    const env = { ...process.env, HOME: path.join(root, 'home'), HB_HOME: path.join(root, 'hb-home'), ARCHON_HOME: path.join(root, 'archon-home') };
    await Promise.all([env.HOME, env.HB_HOME, env.ARCHON_HOME].map(dir => fs.mkdir(dir, { recursive: true })));
    let release, lock;
    try {
      release = JSON.parse(await fs.readFile(path.join(candidate, 'release.json'), 'utf8'));
      lock = JSON.parse(await fs.readFile(path.join(candidate, RELEASE_LOCK), 'utf8'));
    } catch (error) { throw new Error(`sandbox: cannot read candidate release and lock: ${error.message}`); }
    if (!lock.components || lock.fingerprint !== lockFingerprint(lock.components, lock.bases) || release.lockFingerprint !== lock.fingerprint) {
      throw new Error('sandbox: candidate lock fingerprint mismatch');
    }
    const builtInGuide = release.skills?.['hb-guide'] && !release.skills['hb-guide'].component;
    const files = walk(candidate).filter(f => f !== 'release.json' && f !== RELEASE_LOCK && !isLicenceFile(f) && !(builtInGuide && f.startsWith(GUIDE_DIR)));
    if (treeHash(candidate, files) !== release.content) throw new Error('sandbox: candidate release content mismatch');
    let sourceIdentity;
    try { sourceIdentity = await sourceBuilderIdentity(source, env); }
    catch (error) { throw new Error(`sandbox: cannot identify source builder: ${error.message}`); }
    const builderUrl = pathToFileURL(path.join(builderRoot, 'src/build.mjs')).href;
    const identityScript = `import { builderIdentity } from ${JSON.stringify(builderUrl)}; process.stdout.write(JSON.stringify(builderIdentity()))`;
    const runningIdentity = JSON.parse((await execFileAsync(process.execPath, ['--input-type=module', '-e', identityScript], { env, ...startEnv(env), windowsHide: true })).stdout);
    // The host code's identity only: the builder's source fingerprint also covers components a sparse source lacks.
    const host = (b) => ({ version: b?.version, fingerprint: b?.fingerprint, hostFingerprint: b?.hostFingerprint, revision: b?.revision });
    if (!isDeepStrictEqual(sourceIdentity, host(release.builder)) || !isDeepStrictEqual(sourceIdentity, host(runningIdentity))) {
      throw new Error('sandbox: candidate, source and running builder identities differ');
    }
    // An external release uses the supplied checkout's manifest and matching lock.
    const candidatePath = path.resolve(candidate);
    const buildDir = path.dirname(candidatePath);
    const inBuildDir = path.basename(buildDir) === 'build' && STATE_DIRS.includes(path.basename(path.dirname(buildDir)));
    const parentProject = inBuildDir ? path.dirname(path.dirname(buildDir)) : path.resolve(source);
    let parentLock;
    try {
      await fs.access(manifestPath(parentProject));
      parentLock = JSON.parse(await fs.readFile(lockPath(parentProject), 'utf8'));
    } catch (error) { throw new Error(`sandbox: candidate project manifest or lock unavailable: ${error.message}`); }
    if (!isDeepStrictEqual(parentLock, lock)) throw new Error('sandbox: candidate original project or source checkout lock mismatch');
    await verifyBases(lock, env);
    let manifest;
    try {
      const moduleUrl = pathToFileURL(path.join(builderRoot, 'src/manifest.mjs')).href;
      const script = `import { loadManifest } from ${JSON.stringify(moduleUrl)}; process.stdout.write(JSON.stringify(loadManifest(process.argv[1])))`;
      const result = await execFileAsync(process.execPath, ['--input-type=module', '-e', script, parentProject], { env, ...startEnv(env), windowsHide: true });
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
    // Before the rebuild, which takes seconds.
    const tasksFile = path.join(fixture, 'tasks.json');
    try { await fs.access(tasksFile); }
    catch (error) { throw new Error(`sandbox: fixture tasks.json is missing: ${tasksFile}`, { cause: error }); }
    const scratch = await rebuildCandidate({ root, source, parentProject, candidate, manifest, release, lock, env });
    const prepared = await prepareProject({ root, source, fixture, manifest, lock, parentProject: scratch, env, arm, selected });
    return { root, ...prepared, env, parent: { id: release.id, content: release.content, builder: release.builder } }; 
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
