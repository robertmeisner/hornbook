import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';
import { setupSandbox, cleanupSandbox } from '../src/trial-sandbox.mjs';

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

test('external candidate uses the matching builder checkout manifest and lock', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'external-'));
  const source = path.join(inputs, 'source');
  execFileSync('git', ['clone', '--quiet', '--shared', path.resolve('.'), source], { stdio: 'pipe', windowsHide: true });
  // A dirty builder has no revision in its identity; reproduce the running source in the clone.
  await fs.cp(path.resolve('src'), path.join(source, 'src'), { recursive: true });
  await fs.mkdir(path.join(source, 'trial-policy'));
  await fs.writeFile(path.join(source, 'trial-policy', 'policy.md'), 'trial policy\n');
  await fs.writeFile(path.join(source, 'harness.json'), JSON.stringify({ name: 'shop', version: '1.0.0', checks: { first: 'one', second: 'two' }, components: { policy: { kind: 'policy', source: { type: 'local', path: 'trial-policy' } } } }));
  await fs.rm(path.join(source, 'harness.lock.json'), { force: true });
  const script = "import { buildRelease } from './src/build.mjs'; await buildRelease(process.cwd())";
  execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: source, env: process.env, stdio: 'pipe', windowsHide: true });
  const candidate = path.join(inputs, 'external-release');
  await fs.cp(path.join(source, '.harness/build/shop-1.0.0'), candidate, { recursive: true });
  const fixture = path.join(inputs, 'fixture');
  await fs.mkdir(fixture);
  await fs.writeFile(path.join(fixture, 'scenarios.json'), JSON.stringify({ version: 3, scenarios: [{ id: 'deliver', actors: { codex: 'codex:shop-arm' } }] }));
  await assert.rejects(setupSandbox({ candidate, source, fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /candidate rebuild, derivation and ledger seeding are not implemented/);
  const guideFile = path.join(candidate, 'skills/hb-guide/guide.md');
  const originalGuide = await fs.readFile(guideFile);
  await fs.writeFile(guideFile, 'changed guide content');
  await assert.rejects(setupSandbox({ candidate, source, fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /scratch rebuild metadata or lock mismatch/);
  await fs.writeFile(guideFile, originalGuide);
  const extraGuide = path.join(candidate, 'skills/hb-guide/extra.md');
  await fs.writeFile(extraGuide, 'extra guide content');
  await assert.rejects(setupSandbox({ candidate, source, fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /scratch rebuild metadata or lock mismatch/);
  await fs.rm(extraGuide);
  await fs.rm(guideFile);
  await assert.rejects(setupSandbox({ candidate, source, fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /scratch rebuild metadata or lock mismatch/);
  await fs.writeFile(guideFile, originalGuide);
  const releaseFile = path.join(candidate, 'release.json');
  const release = JSON.parse(await fs.readFile(releaseFile, 'utf8'));
  release.tools.unhashed = { bin: 'changed' };
  await fs.writeFile(releaseFile, JSON.stringify(release));
  await assert.rejects(setupSandbox({ candidate, source, fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /scratch rebuild metadata or lock mismatch/);
  delete release.tools.unhashed;
  await fs.writeFile(releaseFile, JSON.stringify(release));
  const manifestFile = path.join(source, 'harness.json');
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
  await fs.writeFile(manifestFile, JSON.stringify({ ...manifest, checks: { second: 'two', first: 'one' } }));
  await assert.rejects(setupSandbox({ candidate, source, fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /candidate rebuild, derivation and ledger seeding are not implemented/);
  await fs.writeFile(manifestFile, JSON.stringify({ ...manifest, checks: { trial: 'false' } }));
  await assert.rejects(setupSandbox({ candidate, source, fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /scratch rebuild metadata or lock mismatch/);
  await fs.writeFile(manifestFile, JSON.stringify(manifest));
  const lockFile = path.join(source, 'harness.lock.json');
  const lock = JSON.parse(await fs.readFile(lockFile, 'utf8'));
  lock.name = 'different';
  await fs.writeFile(lockFile, JSON.stringify(lock));
  await assert.rejects(setupSandbox({ candidate, source, fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /source checkout lock mismatch/);
});

test('setup rejects a changed inherited local component', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'local-component-'));
  const project = path.join(inputs, 'project');
  const candidate = path.join(project, '.harness', 'build', 'shop-1.0.0');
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

test('setup rejects an unknown fixture scenario before an arm can start', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'scenario-'));
  const project = path.join(inputs, 'project');
  const candidate = path.join(project, '.harness', 'build', 'shop-1.0.0');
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
  await fs.writeFile(path.join(inputs, 'scenarios.json'), JSON.stringify({ version: 3, scenarios: [] }));
  await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture: inputs, scenario: 'missing', arm: 'codex', tempRoot: inputs }), /unknown scenario or arm/);
  assert.deepEqual((await fs.readdir(inputs)).sort(), ['project', 'scenarios.json']);
});

test('setup refuses a moved remote tag before building', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'moved-tag-'));
  const remote = path.join(inputs, 'remote');
  const project = path.join(inputs, 'project');
  const candidate = path.join(project, '.harness', 'build', 'shop-1.0.0');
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
  const candidate = path.join(project, '.harness', 'build', 'shop-1.0.0');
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
  const candidate = path.join(project, '.harness', 'build', 'shop-1.0.0');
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
  const candidate = path.join(project, '.harness', 'build', 'shop-1.0.0');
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
  const candidate = path.join(project, '.harness', 'build', 'shop-1.0.0');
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

test('scratch rebuild resolves an absolute inherited manifest within its isolated root', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'absolute-layer-'));
  const base = path.join(inputs, 'base');
  const project = path.join(inputs, 'project');
  const fixture = path.join(inputs, 'fixture');
  await fs.mkdir(path.join(base, 'policy'), { recursive: true });
  await fs.mkdir(project);
  await fs.mkdir(fixture);
  await fs.writeFile(path.join(base, 'policy', 'policy.md'), 'trial policy\n');
  await fs.writeFile(path.join(base, 'harness.json'), JSON.stringify({ name: 'shop', version: '1.0.0', components: { policy: { kind: 'policy', source: { type: 'local', path: 'policy' } } } }));
  await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify({ extends: base }));
  await fs.writeFile(path.join(fixture, 'scenarios.json'), JSON.stringify({ version: 3, scenarios: [{ id: 'deliver', actors: { codex: 'codex:shop-arm' } }] }));
  const { buildRelease } = await import('../src/build.mjs');
  const candidate = (await buildRelease(project)).dir;
  await assert.rejects(setupSandbox({ candidate, source: path.resolve('.'), fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs }), /candidate rebuild, derivation and ledger seeding are not implemented/);
  assert.deepEqual((await fs.readdir(inputs)).sort(), ['base', 'fixture', 'project']);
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
      archon: null, rtk: null, ponytail: null, egm: null, ds: null, shunt: null, core: null, 'read-guard': null, delivery: null, workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' }, shared: {} },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(project, 'policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: 'backlog-component' } },
    },
  }));
  const { buildRelease } = await import('../src/build.mjs');
  const candidate = (await buildRelease(project)).dir;
  const sandbox = await setupSandbox({ candidate, source: path.resolve('.'), fixture: path.resolve('fixtures/shop-api'), scenario: 'deliver', arm: 'codex', tempRoot: inputs });
  try {
    assert.notEqual(sandbox.parent.id, sandbox.derived.id);
    const flow = await fs.readFile(path.join(sandbox.project, '.archon/workflows/harness/sample/sample.yaml'), 'utf8');
    assert.match(flow, /^    provider: codex$/m);
    assert.match(flow, /^    model: "terra"$/m);
    assert.match(flow, /^    effort: high$/m);
    const release = JSON.parse(await fs.readFile(path.join(sandbox.project, '.harness', 'releases', sandbox.derived.id, 'release.json'), 'utf8'));
    assert.deepEqual(release.archon.models.sample.review, { provider: 'codex', model: 'terra', effort: 'high' });
    const { loadManifest } = await import('../src/manifest.mjs');
    const derivedManifest = JSON.parse(await fs.readFile(path.join(sandbox.project, 'harness.json'), 'utf8'));
    const parentManifest = JSON.parse(await fs.readFile(derivedManifest.extends, 'utf8'));
    const inherited = path.resolve(path.dirname(derivedManifest.extends), parentManifest.extends);
    assert.ok(inherited.startsWith(sandbox.root + path.sep));
    await fs.access(inherited);
    const policy = loadManifest(sandbox.project).components.policy.source;
    assert.ok(path.resolve(policy.baseDir, policy.path).startsWith(sandbox.root + path.sep));
    assert.match(await fs.readFile(path.join(sandbox.project, '.archon/workflows/harness/planted-gate/planted-gate.yaml'), 'utf8'), /test "\$ARGUMENTS" != valid/);
    assert.match(await fs.readFile(path.join(sandbox.project, '.archon/workflows/harness/planted-gate/planted-gate.yaml'), 'utf8'), /^provider: codex$/m);
    const git = (...args) => execFileSync('git', args, { cwd: sandbox.project, env: sandbox.env, encoding: 'utf8', windowsHide: true }).trim();
    assert.equal(git('log', '--reverse', '--format=%s', 'main').split('\n')[0], 'Initial trial fixture');
    assert.equal(git('rev-parse', 'main'), git('rev-parse', 'refs/remotes/origin/main'));
    const task = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(sandbox.project, '.harness/bin/task.mjs'), ...args, '--json'], { cwd: sandbox.project, env: sandbox.env, encoding: 'utf8', windowsHide: true }));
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
    const other = await setupSandbox({ candidate, source: path.resolve('.'), fixture: path.resolve('fixtures/shop-api'), scenario: 'workflow', arm: 'claude', tempRoot: inputs });
    try {
      assert.match(await fs.readFile(path.join(other.project, '.archon/workflows/harness/planted-gate/planted-gate.yaml'), 'utf8'), /^provider: claude$/m);
      assert.notEqual(other.root, sandbox.root);
      assert.notEqual(other.origin, sandbox.origin);
      for (const key of ['HOME', 'HB_HOME', 'ARCHON_HOME']) assert.notEqual(other.env[key], sandbox.env[key]);
      const otherTask = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(other.project, '.harness/bin/task.mjs'), ...args, '--json'], { cwd: other.project, env: other.env, encoding: 'utf8', windowsHide: true }));
      assert.equal(otherTask('status', 'SHOP-4').stage, 'READY');
      assert.equal(otherTask('history', '--task', 'SHOP-4').history.filter(row => row.type === 'delegation').length, 1);
      assert.equal(otherTask('history', '--task', 'SHOP-1').history.filter(row => row.type === 'delegation').length, 0);
    } finally { await cleanupSandbox(other); }
    const gap = await setupSandbox({ candidate, source: path.resolve('.'), fixture: path.resolve('fixtures/shop-api'), scenario: 'gap', arm: 'codex', tempRoot: inputs });
    try {
      const gapTask = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(gap.project, '.harness/bin/task.mjs'), ...args, '--json'], { cwd: gap.project, env: gap.env, encoding: 'utf8', windowsHide: true }));
      assert.equal(gapTask('status', 'SHOP-5').stage, 'READY');
      assert.equal(gapTask('history', '--task', 'SHOP-4').history.length, 0);
      assert.equal(gapTask('history', '--task', 'SHOP-5').history.filter(row => row.type === 'delegation').length, 1);
    } finally { await cleanupSandbox(gap); }
    await fs.rm(path.join(project, 'workflow-models.yaml'));
    const manifest = JSON.parse(await fs.readFile(path.join(project, 'harness.json'), 'utf8'));
    manifest.version = '1.0.1';
    await fs.writeFile(path.join(project, 'harness.json'), JSON.stringify(manifest));
    const unmappedCandidate = (await buildRelease(project)).dir;
    const fixture = path.join(inputs, 'fixture');
    await fs.cp(path.resolve('fixtures/shop-api'), fixture, { recursive: true });
    await fs.writeFile(path.join(fixture, 'workflow-models.yaml'), 'default: codex/fixture high\n');
    const unmapped = await setupSandbox({ candidate: unmappedCandidate, source: path.resolve('.'), fixture, scenario: 'deliver', arm: 'codex', tempRoot: inputs });
    try {
      await assert.rejects(fs.access(path.join(unmapped.project, 'workflow-models.yaml')), { code: 'ENOENT' });
      const release = JSON.parse(await fs.readFile(path.join(unmapped.project, '.harness', 'releases', unmapped.derived.id, 'release.json'), 'utf8'));
      assert.notEqual(release.archon.modelSource, "workflow-models.yaml");
    } finally { await cleanupSandbox(unmapped); }

  } finally { await cleanupSandbox(sandbox); }
});

test('setup independently rejects changed tool checksums', async () => {
  const inputs = await fs.mkdtemp(path.join(TEST_TMP, 'checksum-'));
  const remote = path.join(inputs, 'remote');
  const project = path.join(inputs, 'project');
  const candidate = path.join(project, '.harness', 'build', 'shop-1.0.0');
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
