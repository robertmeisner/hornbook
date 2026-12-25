import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';
import { OFFLINE_COMPONENTS } from './offline-components.mjs';
import { setupSandbox, cleanupSandbox, releaseDifferences } from '../src/trial-sandbox.mjs';
import { statePath } from '../src/names.mjs';

// A complete offline project: local policy and backlog components and no remote pins, so a build never reaches the network.
async function offlineProject(dir, { checks, version = '1.0.0', manifestName = 'harness.json' } = {}) {
  await fs.mkdir(dir, { recursive: true });
  await fs.cp(path.resolve('components/policy'), path.join(dir, 'policy'), { recursive: true });
  await fs.cp(path.resolve('components/backlog'), path.join(dir, 'backlog-component'), { recursive: true });
  await fs.writeFile(path.join(dir, manifestName), JSON.stringify({
    extends: 'hb:default', name: 'shop', version, agents: ['claude', 'codex'], ...(checks && { checks }),
    components: {
      ...OFFLINE_COMPONENTS, core: null, 'read-guard': null, 'shell-guard': null, 'fun-worlds': null, authoring: null, delivery: null, workflows: null,
      policy: { kind: 'policy', source: { type: 'local', path: 'policy' } },
      backlog: { kind: 'backlog', source: { type: 'local', path: 'backlog-component' } },
    },
  }));
}

// An external candidate: a checkout with an offline manifest, built and copied out of .hornbook/build.
async function externalCandidate(inputs, { checks } = {}) {
  const source = path.join(inputs, 'source');
  // Only what a build reads from the builder checkout; a full checkout of this repository takes seconds.
  execFileSync('git', ['clone', '--quiet', '--shared', '--no-checkout', path.resolve('.'), source], { stdio: 'pipe', windowsHide: true });
  execFileSync('git', ['sparse-checkout', 'set', 'src', 'bin', 'profiles', 'docs', 'components/backlog'], { cwd: source, stdio: 'pipe', windowsHide: true });
  execFileSync('git', ['checkout', '--quiet'], { cwd: source, stdio: 'pipe', windowsHide: true });
  // A dirty builder has no revision in its identity; reproduce the running source in the clone: its identity covers
  // bin as well as src, so an uncommitted change to either is copied.
  await fs.cp(path.resolve('src'), path.join(source, 'src'), { recursive: true });
  await fs.cp(path.resolve('bin'), path.join(source, 'bin'), { recursive: true });
  // The clone is a source checkout, so its own build records the release version in its package.json, which the builder identity covers.
  // Releasing at the builder's version leaves that file as the running builder has it.
  const version = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8')).version;
  await offlineProject(source, { checks, version, manifestName: 'hornbook.json' });
  await fs.rm(path.join(source, 'workflow-models.yaml'), { force: true });
  const script = "import { buildRelease } from './src/build.mjs'; await buildRelease(process.cwd())";
  execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: source, env: process.env, stdio: 'pipe', windowsHide: true });
  const candidate = path.join(inputs, 'external-release');
  await fs.cp(statePath(source, `build/shop-${version}`), candidate, { recursive: true });
  return { source, candidate, version };
}

function taskJson(project, env, ...args) {
  return JSON.parse(execFileSync(process.execPath, [statePath(project, 'bin/task.mjs'), ...args, '--json'], { cwd: project, env, encoding: 'utf8', windowsHide: true }));
}
const delegations = (sandbox, id) => taskJson(sandbox.project, sandbox.env, 'history', '--task', id).history.filter((row) => row.type === 'delegation').length;

test('setup fails closed and removes its partial root', async () => {
  const tempRoot = await fs.mkdtemp(path.join(TEST_TMP, 'sandboxes-'));
  await assert.rejects(setupSandbox({ candidate: tempRoot, source: tempRoot, fixture: tempRoot, scenario: 'deliver', arm: 'codex', tempRoot }), /cannot read candidate release and lock/);
  assert.deepEqual(await fs.readdir(tempRoot), []);
  await assert.rejects(setupSandbox({}), /candidate is required/);
});

test('setup rejects a fixture containing a git repository', async () => {
  const fixture = await fs.mkdtemp(path.join(TEST_TMP, 'fixture-git-'));
  await fs.mkdir(path.join(fixture, '.git'));
  await assert.rejects(setupSandbox({ candidate: fixture, source: fixture, fixture, scenario: 'deliver', arm: 'codex', tempRoot: fixture }), /fixture must not contain .git/);
});

test('cleanup is repeatable and leaves outside evidence', async () => {
  const parent = await fs.mkdtemp(path.join(TEST_TMP, 'cleanup-'));
  const root = path.join(parent, 'sandbox');
  await fs.mkdir(root);
  await fs.writeFile(path.join(parent, 'evidence'), 'saved');
  await cleanupSandbox({ root });
  await cleanupSandbox({ root });
  assert.equal(await fs.readFile(path.join(parent, 'evidence'), 'utf8'), 'saved');
  await assert.rejects(cleanupSandbox({ root: 'relative' }), /absolute root/);
});


test('setup reports an unavailable temporary root', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'inputs-'));
  await assert.rejects(
    setupSandbox({ candidate: inputs, source: inputs, fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: path.join(inputs, 'missing') }),
    /sandbox: cannot create temporary root/
  );
});


test('setup rejects a damaged candidate or lock before starting an arm', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'candidate-'));
  const candidate = path.join(inputs, 'release');
  await fs.mkdir(candidate);
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const lock = { components: {}, fingerprint: lockFingerprint({}) };
  await fs.writeFile(path.join(candidate, 'payload'), 'original');
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint };
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  const args = { candidate, source: inputs, fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs };
  await fs.writeFile(path.join(candidate, 'payload'), 'damaged');
  await assert.rejects(setupSandbox(args), /candidate release content mismatch/);
  await fs.writeFile(path.join(candidate, 'payload'), 'original');
  lock.fingerprint = 'damaged';
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await assert.rejects(setupSandbox(args), /candidate lock fingerprint mismatch/);
  assert.deepEqual((await fs.readdir(inputs)).sort(), ['release']);
});

test('setup rejects a candidate when the source builder cannot be identified', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'builder-'));
  const candidate = path.join(inputs, 'release');
  await fs.mkdir(candidate);
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const lock = { components: {}, fingerprint: lockFingerprint({}) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint };
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await assert.rejects(setupSandbox({ candidate, source: inputs, fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /cannot identify source builder/);
  assert.deepEqual(await fs.readdir(inputs), ['release']);
});

test('setup refuses a candidate without its original project manifest', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'provenance-'));
  const candidate = path.join(inputs, 'release');
  await fs.mkdir(candidate);
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const { builderIdentity } = await import('../src/build.mjs');
  const lock = { components: {}, fingerprint: lockFingerprint({}) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint, builder: builderIdentity() };
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /original project/);
  assert.deepEqual(await fs.readdir(inputs), ['release']);
});

test('external candidate uses the matching source manifest and lock', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'external-'));
  const { source, candidate, version } = await externalCandidate(inputs, { checks: { first: 'one', second: 'two' } });
  // The fixture brings its own workflow models, which must not reach the trial project.
  const fixture = path.join(inputs, 'fixture');
  await fs.cp(path.resolve('fixtures/shop-api'), fixture, { recursive: true });
  await fs.writeFile(path.join(fixture, 'workflow-models.yaml'), 'default: codex/fixture high\n');
  const args = { candidate, source, fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs };

  // Equivalent manifest keys in another order still permit setup.
  const manifestFile = path.join(source, 'hornbook.json');
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
  const reordered = Object.fromEntries(Object.entries(manifest).reverse()
    .map(([key, value]) => [key, key === 'checks' ? { second: value.second, first: value.first } : value]));
  await fs.writeFile(manifestFile, JSON.stringify(reordered));

  const guideFile = path.join(candidate, 'skills/hb-guide/guide.md');
  const sandbox = await setupSandbox(args);
  try {
    assert.notEqual(sandbox.parent.id, sandbox.derived.id);
    assert.equal(sandbox.parent.id, `shop-${version}`);
    assert.equal(sandbox.derived.id, `shop-trial-${version}`);
    assert.ok(sandbox.parent.content && sandbox.parent.builder?.version);
    assert.ok(sandbox.derived.content && sandbox.derived.builder?.version);
    assert.equal((await fs.stat(sandbox.project)).isDirectory(), true);
    assert.match(await fs.readFile(path.join(sandbox.project, '.archon/workflows/hornbook/planted-gate/planted-gate.yaml'), 'utf8'), /^provider: codex$/m);
    assert.equal(taskJson(sandbox.project, sandbox.env, 'status', 'SHOP-1').stage, 'READY');
    for (const key of ['HOME', 'HB_HOME', 'ARCHON_HOME']) assert.ok(sandbox.env[key].startsWith(sandbox.root + path.sep));
    await assert.rejects(fs.access(path.join(sandbox.project, 'workflow-models.yaml')), { code: 'ENOENT' });
    const derived = JSON.parse(await fs.readFile(path.join(sandbox.project, '.hornbook/releases', sandbox.derived.id, 'release.json'), 'utf8'));
    assert.notEqual(derived.archon.modelSource, 'workflow-models.yaml');

    // A second trial beside the first, refused after its rebuild: it had a folder of its own and removed only that one.
    const guide = await fs.readFile(guideFile);
    await fs.writeFile(guideFile, 'changed guide content');
    await assert.rejects(setupSandbox(args), /scratch rebuild metadata or lock mismatch: guide$/);
    await fs.writeFile(guideFile, guide);
    const left = (await fs.readdir(inputs)).filter((name) => name.startsWith('hb-trial-'));
    assert.deepEqual(left, [path.basename(sandbox.root)], 'the first trial stands alone');
    for (const dir of [sandbox.project, sandbox.origin, sandbox.env.HOME, sandbox.env.HB_HOME, sandbox.env.ARCHON_HOME]) await fs.access(dir);
  } finally { await cleanupSandbox(sandbox); }
  await assert.rejects(fs.access(sandbox.root), { code: 'ENOENT' });

  // The comparison every set-up asks after its rebuild, on a copy of the candidate: one difference at a time.
  const release = JSON.parse(await fs.readFile(path.join(candidate, 'release.json'), 'utf8'));
  const lockFile = path.join(source, 'hornbook.lock.json');
  const lock = JSON.parse(await fs.readFile(lockFile, 'utf8'));
  const rebuilt = path.join(inputs, 'rebuilt');
  await fs.cp(candidate, rebuilt, { recursive: true });
  const differences = (other = {}) => releaseDifferences(rebuilt, { candidate, release, lock, ...other });
  assert.deepEqual(await differences(), [], 'an equal rebuild');
  const extraGuide = path.join(candidate, 'skills/hb-guide/extra.md');
  await fs.writeFile(extraGuide, 'extra guide content');
  assert.deepEqual(await differences(), ['guide'], 'a guide file more');
  await fs.rm(extraGuide);
  await fs.rm(guideFile);
  assert.deepEqual(await differences(), ['guide'], 'a guide file less');
  await fs.cp(path.join(rebuilt, 'skills/hb-guide/guide.md'), guideFile);
  assert.deepEqual(await differences({ release: { ...release, tools: { ...release.tools, unhashed: { bin: 'changed' } } } }), ['release.json tools'], 'other metadata');
  assert.deepEqual(await differences({ lock: { ...lock, name: 'different' } }), ['lock'], 'another lock');
  const policyFile = path.join(rebuilt, 'policy.md');
  const policy = await fs.readFile(policyFile);
  await fs.writeFile(policyFile, 'changed policy');
  assert.deepEqual(await differences(), ['content'], 'another installed file');
  await fs.writeFile(policyFile, policy);
  assert.deepEqual(await differences(), [], 'the candidate as it was');

  await fs.writeFile(manifestFile, JSON.stringify({ ...reordered, checks: { ...reordered.checks, first: 'changed' } }));
  await assert.rejects(setupSandbox(args), /scratch rebuild metadata or lock mismatch/);
  await fs.writeFile(manifestFile, JSON.stringify(reordered));
  await fs.writeFile(lockFile, JSON.stringify({ ...lock, name: 'different' }));
  await assert.rejects(setupSandbox(args), /source checkout lock mismatch/);
  assert.deepEqual((await fs.readdir(inputs)).sort(), ['external-release', 'fixture', 'rebuilt', 'source']);
});

test('setup rejects a changed inherited local component', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'local-component-'));
  const project = path.join(inputs, 'project');
  const candidate = statePath(project, 'build', 'shop-1.0.0');
  const component = path.join(inputs, 'component');
  await fs.mkdir(candidate, { recursive: true });
  await fs.mkdir(component);
  await fs.writeFile(path.join(component, 'policy.md'), 'original');
  const { loadManifest } = await import('../src/manifest.mjs');
  const { resolveComponent, lockFingerprint } = await import('../src/resolve.mjs');
  const { treeHash } = await import('../src/util.mjs');
  const { builderIdentity } = await import('../src/build.mjs');
  await fs.writeFile(path.join(inputs, 'harness.json'), JSON.stringify({ name: 'shop', version: '1.0.0', components: { policy: { kind: 'policy', source: { type: 'local', path: 'component' } } } }));
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ extends: '../harness.json' }));
  const manifest = loadManifest(project);
  const components = { policy: await resolveComponent('policy', manifest.components.policy) };
  const lock = { components, fingerprint: lockFingerprint(components) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint, builder: builderIdentity() };
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(project, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(component, 'policy.md'), 'changed');
  await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /local component policy does not match/);
});

test('cleanup refuses a filesystem root', async () => {
  await assert.rejects(cleanupSandbox({ root: path.parse(path.resolve('.')).root }), /filesystem root/);
});

test('setup rejects an unknown fixture scenario or a missing tasks.json before the rebuild, and removes its partial root', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'scenario-'));
  const project = path.join(inputs, 'project');
  const candidate = statePath(project, 'build', 'shop-1.0.0');
  await fs.mkdir(candidate, { recursive: true });
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const { builderIdentity } = await import('../src/build.mjs');
  const lock = { components: {}, fingerprint: lockFingerprint({}) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint, builder: builderIdentity() };
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ name: 'shop', version: '1.0.0', components: {} }));
  await fs.writeFile(path.join(project, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await fs.writeFile(path.join(inputs, 'scenarios.json'), JSON.stringify({ version: 3, scenarios: [{ id: 'deliver', actors: { codex: 'codex:shop-arm' } }] }));
  const args = { candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs };
  await assert.rejects(setupSandbox({ ...args, scenario: 'missing' }), /unknown scenario or arm/);
  // This candidate is no real build, so a set-up that rebuilt it first would report the rebuild instead.
  await assert.rejects(setupSandbox(args), (error) => error.message.includes(`fixture tasks.json is missing: ${path.join(inputs, 'tasks.json')}`));
  assert.deepEqual((await fs.readdir(inputs)).sort(), ['project', 'scenarios.json']);
});

test('setup refuses a moved remote tag before building', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'moved-tag-'));
  const remote = path.join(inputs, 'remote');
  const project = path.join(inputs, 'project');
  const candidate = statePath(project, 'build', 'shop-1.0.0');
  await fs.mkdir(remote);
  await fs.mkdir(candidate, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: remote, stdio: 'pipe', windowsHide: true }).toString().trim();
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'first');
  const first = git('rev-parse', 'HEAD');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'second');
  git('tag', 'v1.0.0');
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const { builderIdentity } = await import('../src/build.mjs');
  const source = { type: 'git', url: remote, constraint: '1.0.0' };
  const components = { remote: { kind: 'policy', source, version: '1.0.0', tag: 'v1.0.0', commit: first } };
  const lock = { components, fingerprint: lockFingerprint(components) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint, builder: builderIdentity() };
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ name: 'shop', version: '1.0.0', components: { remote: { kind: 'policy', source } } }));
  await fs.writeFile(path.join(project, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /tag mismatch for remote/);
  assert.deepEqual((await fs.readdir(inputs)).sort(), ['project', 'remote']);
});

test('setup checks an inherited tag before loading its cached manifest', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'moved-base-'));
  const remote = path.join(inputs, 'remote');
  const project = path.join(inputs, 'project');
  const candidate = statePath(project, 'build', 'shop-1.0.0');
  await fs.mkdir(remote);
  await fs.mkdir(candidate, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: remote, stdio: 'pipe', windowsHide: true }).toString().trim();
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'first');
  const first = git('rev-parse', 'HEAD');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'second');
  git('tag', 'v1.0.0');
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const { builderIdentity } = await import('../src/build.mjs');
  const ref = `git:${remote}@1.0.0`;
  const bases = { [ref]: { version: '1.0.0', tag: 'v1.0.0', commit: first } };
  const lock = { components: {}, bases, fingerprint: lockFingerprint({}, bases) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint, builder: builderIdentity() };
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ extends: ref }));
  await fs.writeFile(path.join(project, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /tag mismatch for git:/);
  assert.deepEqual((await fs.readdir(inputs)).sort(), ['project', 'remote']);
});


test('setup rejects extra locked components even when the lock fingerprint is valid', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'extra-lock-'));
  const project = path.join(inputs, 'project');
  const candidate = statePath(project, 'build', 'shop-1.0.0');
  await fs.mkdir(candidate, { recursive: true });
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const { builderIdentity } = await import('../src/build.mjs');
  const components = { extra: { kind: 'policy', version: '1.0.0' } };
  const lock = { components, fingerprint: lockFingerprint(components) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint, builder: builderIdentity() };
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ name: 'shop', version: '1.0.0', components: {} }));
  await fs.writeFile(path.join(project, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /lock components do not match manifest/);
  assert.deepEqual(await fs.readdir(inputs), ['project']);
});


test('setup refuses a lock whose pinned commit names a different source', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'source-mismatch-'));
  const project = path.join(inputs, 'project');
  const candidate = statePath(project, 'build', 'shop-1.0.0');
  await fs.mkdir(candidate, { recursive: true });
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const { builderIdentity } = await import('../src/build.mjs');
  const commit = 'a'.repeat(40);
  const source = { type: 'git', url: '/source', commit };
  const components = { remote: { kind: 'policy', source: { ...source, url: '/different' }, version: commit.slice(0, 12), commit, tag: null } };
  const lock = { components, fingerprint: lockFingerprint(components) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint, builder: builderIdentity() };
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ name: 'shop', version: '1.0.0', components: { remote: { kind: 'policy', source } } }));
  await fs.writeFile(path.join(project, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /source mismatch for remote/);
  assert.deepEqual(await fs.readdir(inputs), ['project']);
});

test('cleanup refuses the current working directory', async () => {
  await assert.rejects(cleanupSandbox({ root: process.cwd() }), /refusing to remove the current working directory/);
});

test('setup refuses an inherited remote base without a release tag', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'untagged-base-'));
  const project = path.join(inputs, 'project');
  const candidate = statePath(project, 'build', 'shop-1.0.0');
  await fs.mkdir(candidate, { recursive: true });
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const { builderIdentity } = await import('../src/build.mjs');
  const ref = `git:${path.join(inputs, 'missing-local-remote')}`;
  const bases = { [ref]: { version: 'aaaaaaaaaaaa', tag: null, commit: 'a'.repeat(40) } };
  const lock = { components: {}, bases, fingerprint: lockFingerprint({}, bases) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint, builder: builderIdentity() };
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ extends: ref }));
  await fs.writeFile(path.join(project, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /base.*no locked tag/);
  assert.deepEqual(await fs.readdir(inputs), ['project']);
});

test('absolute inherited manifest is rebuilt within the isolated sandbox', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'absolute-layer-'));
  const base = path.join(inputs, 'base');
  const project = path.join(inputs, 'project');
  await offlineProject(base);
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ extends: base }));
  const { buildRelease } = await import('../src/build.mjs');
  const candidate = (await buildRelease(project)).dir;
  const sandbox = await setupSandbox({ candidate, source: path.resolve('.'), fixture: path.resolve('fixtures/shop-api'), scenario: 'workflow', arm: 'claude', tempRoot: inputs });
  try {
    assert.notEqual(sandbox.parent.id, sandbox.derived.id);
    // The derived project's manifest chain, including the inherited layer, resolves inside the isolated root.
    const derivedManifest = JSON.parse(await fs.readFile(path.join(sandbox.project, 'hornbook.json'), 'utf8'));
    assert.ok(derivedManifest.extends.startsWith(sandbox.root + path.sep));
    const parentManifest = JSON.parse(await fs.readFile(derivedManifest.extends, 'utf8'));
    assert.ok(!path.isAbsolute(parentManifest.extends));
    const inherited = path.resolve(path.dirname(derivedManifest.extends), parentManifest.extends);
    assert.ok(inherited.startsWith(sandbox.root + path.sep));
    assert.equal(JSON.parse(await fs.readFile(inherited, 'utf8')).name, 'shop');
    const { loadManifest } = await import('../src/manifest.mjs');
    const policy = loadManifest(sandbox.project).components.policy.source;
    assert.ok(path.resolve(policy.baseDir, policy.path).startsWith(sandbox.root + path.sep));
    assert.match(await fs.readFile(path.join(sandbox.project, '.archon/workflows/hornbook/planted-gate/planted-gate.yaml'), 'utf8'), /^provider: claude$/m);
    assert.equal(taskJson(sandbox.project, sandbox.env, 'status', 'SHOP-4').stage, 'READY');
    assert.equal(delegations(sandbox, 'SHOP-4'), 1);
    assert.equal(delegations(sandbox, 'SHOP-1'), 0);
  } finally { await cleanupSandbox(sandbox); }
  await assert.rejects(fs.access(sandbox.root), { code: 'ENOENT' });
  assert.deepEqual((await fs.readdir(inputs)).sort(), ['base', 'project']);
});

// DH-2866: the scratch copy reaches the shipped harness as a folder of its own, which must not change the recorded layers.
test('a project on a folder harness is rebuilt with the layers of its candidate', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'folder-harness-'));
  const project = path.join(inputs, 'project');
  await offlineProject(path.join(inputs, 'film'));
  await fs.mkdir(path.join(project, 'flows/sample'), { recursive: true });
  await fs.writeFile(path.join(project, 'flows/sample/sample.yaml'), 'name: sample\ndescription: Runs a sample.\nprovider: {{provider}}\nnodes:\n  - id: gate # hb:gate\n    bash: true\n');
  // The trial's own component name stops the set-up right after a rebuild it accepted, which spares seeding a trial project.
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({
    extends: '../film', name: 'my-film', version: '1.0.0', archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    components: { 'trial-workflows': { kind: 'workflows', source: { type: 'local', path: 'flows' }, shared: {} } },
  }));
  const { buildRelease } = await import('../src/build.mjs');
  const candidate = (await buildRelease(project)).dir;
  const recordFile = path.join(candidate, 'release.json');
  const release = JSON.parse(await fs.readFile(recordFile, 'utf8'));
  assert.deepEqual(release.layers?.map((l) => [l.name, l.origin]), [['my-film', 'project'], ['shop', 'folder'], ['default', 'shipped']]);
  assert.deepEqual(release.workflows, { sample: { component: 'trial-workflows', description: 'Runs a sample.' } });
  const args = { candidate, source: path.resolve('.'), fixture: path.resolve('fixtures/shop-api'), scenario: 'deliver', arm: 'codex', tempRoot: inputs };
  await assert.rejects(setupSandbox(args), /trial-workflows component already exists/);
  // The layers are worked out again from the project, so a candidate whose record says otherwise is refused, and by name.
  await fs.writeFile(recordFile, JSON.stringify({ ...release, layers: release.layers.slice(1) }));
  await assert.rejects(setupSandbox(args), /scratch rebuild metadata or lock mismatch: release\.json layers$/);
});

// DH-2911: the scratch copy writes each manifest on one line, which must not change the recorded places of the policy lines.
test('a project whose rules do not all fit is rebuilt with the places of its candidate', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'left-out-rules-'));
  const project = path.join(inputs, 'project');
  const film = path.join(inputs, 'film');
  await offlineProject(film);
  const harness = JSON.parse(await fs.readFile(path.join(film, 'harness.json'), 'utf8'));
  harness.components.core = { kind: 'plugin', source: { type: 'local', path: path.resolve('components/core') } };
  await fs.writeFile(path.join(film, 'harness.json'), JSON.stringify({ ...harness, policy: { append: ['- Film: a short rule.'] } }));
  await fs.mkdir(path.join(project, 'flows/sample'), { recursive: true });
  await fs.writeFile(path.join(project, 'flows/sample/sample.yaml'), 'name: sample\ndescription: Runs a sample.\nprovider: {{provider}}\nnodes:\n  - id: gate # hb:gate\n    bash: true\n');
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({
    policy: { append: ['x'.repeat(9000)] }, extends: '../film', name: 'my-film', version: '1.0.0', archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    components: { 'trial-workflows': { kind: 'workflows', source: { type: 'local', path: 'flows' }, shared: {} } },
  }, null, 2));
  const { buildRelease } = await import('../src/build.mjs');
  const built = await buildRelease(project);
  assert.deepEqual(built.startupRules.leftOut, ['harness.json line 4']);
  // As above: this refusal comes right after a rebuild the trial accepted.
  await assert.rejects(setupSandbox({ candidate: built.dir, source: path.resolve('.'), fixture: path.resolve('fixtures/shop-api'), scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /trial-workflows component already exists/);
});

test('setup rebuilds a candidate whose local component is an absolute path inside the builder checkout', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'trial-in-builder-'));
  const project = path.join(inputs, 'candidate-project');
  await fs.mkdir(project);
  await fs.mkdir(path.join(project, 'flows', 'sample'), { recursive: true });
  await fs.writeFile(path.join(project, 'flows', 'sample', 'sample.yaml'), 'name: sample\nprovider: {{provider}}\nnodes:\n  - id: gate # hb:gate\n    bash: true\n');
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({
    extends: 'hb:default', name: 'shop', version: '1.0.0', agents: ['codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    components: {
      ...OFFLINE_COMPONENTS, core: null, 'read-guard': null, 'shell-guard': null, authoring: null, delivery: null, workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' }, shared: {} },
      policy: { kind: 'policy', source: { type: 'local', path: path.resolve('components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.resolve('components/backlog') } },
    },
  }));
  const { buildRelease } = await import('../src/build.mjs');
  const candidate = (await buildRelease(project)).dir;
  const sandbox = await setupSandbox({ candidate, source: path.resolve('.'), fixture: path.resolve('fixtures/shop-api'), scenario: 'gap', arm: 'codex', tempRoot: inputs });
  try {
    assert.notEqual(sandbox.parent.id, sandbox.derived.id);
    assert.equal(taskJson(sandbox.project, sandbox.env, 'status', 'SHOP-5').stage, 'READY');
    // The gap scenario seeds SHOP-1 to SHOP-3 and SHOP-5 (src/trial-sandbox.mjs); SHOP-4 is not a task there.
    assert.throws(() => delegations(sandbox, 'SHOP-4'), /no task SHOP-4/);
    assert.equal(delegations(sandbox, 'SHOP-5'), 1);
  } finally { await cleanupSandbox(sandbox); }
});

test('setup creates and seeds a disposable trial project', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'trial-success-'));
  const project = path.join(inputs, 'candidate-project');
  await fs.mkdir(project);
  await fs.cp(path.resolve('components/policy'), path.join(project, 'policy'), { recursive: true });
  await fs.cp(path.resolve('components/backlog'), path.join(project, 'backlog-component'), { recursive: true });
  await fs.mkdir(path.join(project, 'flows', 'sample'), { recursive: true });
  await fs.writeFile(path.join(project, 'flows', 'sample', 'sample.yaml'), 'name: sample\nprovider: {{provider}}\nnodes:\n  - id: gate # hb:gate\n    bash: true\n  - id: review\n    depends_on: [gate]\n    context: fresh\n    prompt: Review\n');
  await fs.writeFile(path.join(project, 'workflow-models.yaml'), 'default: codex/terra high\n');
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({
    extends: 'hb:default', name: 'shop', version: '1.0.0', agents: ['codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    components: {
      ...OFFLINE_COMPONENTS, core: null, 'read-guard': null, 'shell-guard': null, authoring: null, delivery: null, workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' }, shared: {} },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(project, 'policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: 'backlog-component' } },
    },
  }));
  const { buildRelease } = await import('../src/build.mjs');
  const candidate = (await buildRelease(project)).dir;
  const sandbox = await setupSandbox({ candidate, source: path.resolve('.'), fixture: path.resolve('fixtures/shop-api'), scenario: 'deliver', arm: 'codex', tempRoot: inputs });
  try {
    assert.notEqual(sandbox.parent.id, sandbox.derived.id);
    const flow = await fs.readFile(path.join(sandbox.project, '.archon/workflows/hornbook/sample/sample.yaml'), 'utf8');
    assert.match(flow, /^    provider: codex$/m);
    assert.match(flow, /^    model: "terra"$/m);
    assert.match(flow, /^    effort: high$/m);
    const release = JSON.parse(await fs.readFile(path.join(sandbox.project, '.hornbook', 'releases', sandbox.derived.id, 'release.json'), 'utf8'));
    assert.deepEqual(release.archon.models.sample.review, { provider: 'codex', model: 'terra', effort: 'high' });
    const { loadManifest } = await import('../src/manifest.mjs');
    const derivedManifest = JSON.parse(await fs.readFile(path.join(sandbox.project, 'hornbook.json'), 'utf8'));
    const parentManifest = JSON.parse(await fs.readFile(derivedManifest.extends, 'utf8'));
    const inherited = path.resolve(path.dirname(derivedManifest.extends), parentManifest.extends);
    assert.ok(inherited.startsWith(sandbox.root + path.sep));
    await fs.access(inherited);
    const policy = loadManifest(sandbox.project).components.policy.source;
    assert.ok(path.resolve(policy.baseDir, policy.path).startsWith(sandbox.root + path.sep));
    assert.match(await fs.readFile(path.join(sandbox.project, '.archon/workflows/hornbook/planted-gate/planted-gate.yaml'), 'utf8'), /test "\$ARGUMENTS" != valid/);
    assert.match(await fs.readFile(path.join(sandbox.project, '.archon/workflows/hornbook/planted-gate/planted-gate.yaml'), 'utf8'), /^provider: codex$/m);
    const git = (...args) => execFileSync('git', args, { cwd: sandbox.project, env: sandbox.env, encoding: 'utf8', windowsHide: true }).trim();
    assert.equal(git('log', '--reverse', '--format=%s', 'main').split('\n')[0], 'Initial trial fixture');
    assert.equal(git('rev-parse', 'main'), git('rev-parse', 'refs/remotes/origin/main'));
    const task = (...args) => JSON.parse(execFileSync(process.execPath, [statePath(sandbox.project, 'bin/task.mjs'), ...args, '--json'], { cwd: sandbox.project, env: sandbox.env, encoding: 'utf8', windowsHide: true }));
    assert.equal(task('status', 'SHOP-1').stage, 'READY');
    assert.notEqual(task('status', 'SHOP-2').stage, 'READY');
    assert.notEqual(task('status', 'SHOP-3').stage, 'READY');
    assert.equal(git('rev-parse', 'refs/heads/hb/backlog'), git('ls-remote', 'origin', 'refs/heads/hb/backlog').split('\t')[0]);
    const show = task('show', 'SHOP-1');
    assert.match(JSON.stringify(show), /human:shop-po/);
    assert.match(JSON.stringify(show), /pool:agents/);
    assert.match(JSON.stringify(task('history', '--task', 'SHOP-1')), /codex:shop-arm/);
    assert.doesNotMatch(JSON.stringify(task('history', '--task', 'SHOP-2')), /codex:shop-arm/);
    assert.doesNotMatch(JSON.stringify(task('history', '--task', 'SHOP-3')), /codex:shop-arm/);
    for (const id of ['SHOP-2', 'SHOP-3']) {
      assert.equal(task('history', '--task', id).history.filter(row => row.type === 'delegation').length, 0);
    }
    assert.equal(task('next', '--parallel', '1', '--as', 'codex:shop-arm').tasks[0].id, 'SHOP-1');
    for (const key of ['HOME', 'HB_HOME', 'ARCHON_HOME']) assert.ok(sandbox.env[key].startsWith(sandbox.root + path.sep));
  } finally { await cleanupSandbox(sandbox); }
});

test('setup independently rejects changed tool checksums', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'checksum-'));
  const remote = path.join(inputs, 'remote');
  const project = path.join(inputs, 'project');
  const candidate = statePath(project, 'build', 'shop-1.0.0');
  await fs.mkdir(remote);
  await fs.mkdir(candidate, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: remote, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'release');
  git('tag', 'v1.0.0');
  const commit = git('rev-parse', 'HEAD');
  const { treeHash } = await import('../src/util.mjs');
  const { lockFingerprint } = await import('../src/resolve.mjs');
  const { builderIdentity } = await import('../src/build.mjs');
  const source = { type: 'github-release', url: remote, constraint: '1.0.0' };
  const assets = { 'linux-x64': 'tool.tar.gz' };
  const components = { tool: { kind: 'tool', source, version: '1.0.0', tag: 'v1.0.0', commit, assets: { 'linux-x64': { name: 'tool.tar.gz', sha256: 'a'.repeat(64) } } } };
  const lock = { components, fingerprint: lockFingerprint(components) };
  const release = { content: treeHash(candidate), lockFingerprint: lock.fingerprint, builder: builderIdentity() };
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ name: 'shop', version: '1.0.0', components: { tool: { kind: 'tool', source, assets } } }));
  await fs.writeFile(path.join(project, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'harness.lock.json'), JSON.stringify(lock));
  await fs.writeFile(path.join(candidate, 'release.json'), JSON.stringify(release));
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, text: async () => `${'b'.repeat(64)}  tool.tar.gz\n` });
  try {
    await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /checksum mismatch for tool/);
    globalThis.fetch = async () => ({ ok: true, text: async () => `${'a'.repeat(64)}  tool.tar.gz unexpected\n` });
    await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /checksum mismatch for tool/);
    assert.deepEqual((await fs.readdir(inputs)).sort(), ['project', 'remote']);
  } finally { globalThis.fetch = fetch; }
});
