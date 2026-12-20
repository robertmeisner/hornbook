import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { cpSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path, { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { comparePairs, saveComparison, selectTasks } from '../benchmarks/heavy/analysis.mjs';
import { verifyRenderedModels } from '../benchmarks/heavy/model.mjs';
import { makePlan } from '../benchmarks/heavy/plan.mjs';
import * as heavyOracle from '../benchmarks/heavy/oracle.mjs';
import * as runner from '../benchmarks/heavy/run.mjs';
import { runSandbox, withLocalRoute } from '../benchmarks/heavy/sandbox.mjs';
import { benchmarkCard, taskToPatch } from '../benchmarks/heavy/task.mjs';
import { parseTask, renderSkeleton } from '../components/backlog/lib/format.mjs';
import { releasePath } from '../src/project.mjs';
import { hostPlatform, toolPath } from '../src/tools.mjs';
import { sha256, treeHash, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

// The subscription fixture checks its exact child environment.
delete process.env.NODE_V8_COVERAGE;

const { admitLocal, runPair, solveHarness, stageSolver, validateStagedInputs, validatedScore, verify } = runner;
const ids = ['a__a-100', 'a__a-101', 'b__b-102'];
const seed = 'repeatable';
const scored = success => ({ status: 'scored', success });
const failed = status => ({ status });

test('seeded selection is independent of enumeration order and rejects duplicates', () => {
  const selected = selectTasks(ids, 2, seed);
  assert.deepEqual(selected, selectTasks([...ids].reverse(), 2, seed));
  assert.equal(new Set(selected).size, 2);
  assert.throws(() => selectTasks([...ids, ids[0]], 2, seed), /unique/);
  assert.throws(() => selectTasks(ids, 4, seed), /sample size/);
});

test('pairs include failed agents and gate timeouts, exclude missing infrastructure and bootstrap binary deltas', () => {
  const attempts = {
    [ids[0]]: { plain: failed('agent-failure'), harness: scored(true) },
    [ids[1]]: { plain: failed('timeout'), harness: failed('gate-failure') },
    [ids[2]]: { plain: { status: 'infrastructure-failure', reason: 'verifier' } },
  };
  const result = comparePairs(ids, attempts, seed);
  assert.deepEqual(result, {
    selected: 3, completed: 2, excludedCount: 1,
    excluded: [{ id: ids[2], plain: 'verifier', harness: 'missing attempt' }],
    potentialBias: true, insufficientEvidence: false,
    mean: 0.5, interval95: [0, 1], inconclusive: true, plumbing: false,
  });
  assert.deepEqual(comparePairs(ids, attempts, seed), result);
  assert.equal(comparePairs(ids.slice(0, 1), attempts, seed).interval95, null);
  assert.equal(comparePairs(ids.slice(0, 1), attempts, seed).insufficientEvidence, true);

  attempts[ids[1]].harness = scored(true);
  assert.deepEqual(comparePairs(ids.slice(0, 2), attempts, seed).interval95, [1, 1]);
  assert.equal(comparePairs(ids.slice(0, 2), attempts, seed).inconclusive, false);
  assert.equal(comparePairs(ids, attempts, seed).inconclusive, true);
});

const workflow = model => `provider: claude
model: ${model}
nodes:
  - id: build
    prompt: |
      benchmark input
  - id: review
    model: "${model}"
    prompt: |
      independent review
`;

test('checks the rendered nodes including an explicit override and refuses a fallback', async t => {
  const choice = { provider: 'claude', model: 'local-model' };
  const source = workflow(choice.model);
  assert.deepEqual(verifyRenderedModels({ task: source }, choice), {
    'task.build': choice, 'task.review': choice,
  });
  assert.throws(() => verifyRenderedModels({ task: source.replace('model: "local-model"', 'model: other') }, choice),
    /Model mismatch at task.review/);
  assert.throws(() => verifyRenderedModels({ task: source.replace('model: "local-model"', 'fallbackModel: other') }, choice),
    /single model and route/);
  await t.test('subscription preview refuses effective route drift', () => {
    const fixture = subscriptionFixture('drift');
    const { project, config, env, card, install, installed, harnessConfig } = fixture;
    const { DISABLE_AUTOUPDATER: _autoupdater, ...updatesDefault } = env;
    assert.throws(() => makePlan(project, config, updatesDefault), /arms differ in traffic.*DISABLE_AUTOUPDATER/);
    assert.throws(() => makePlan(project, config, { ...env, DISABLE_AUTOUPDATER: '0' }), /arms differ in traffic.*DISABLE_AUTOUPDATER/);
    const { launch } = makePlan(project, config, env);
    const effective = { model: config.model, effort: 'medium', effortOverride: null, nonessentialTraffic: null,
      disableAutoupdater: '1', doNotTrack: '1' };
    assert.deepEqual(launch.plain.effective, effective);
    assert.deepEqual(launch.harness.effective, effective);
    assert.equal(launch.harness.task.effort, 'medium');
    const explicitMedium = makePlan(project, config, { ...env, CLAUDE_CODE_EFFORT_LEVEL: 'medium' }).launch;
    assert.equal(explicitMedium.plain.effective.effortOverride, 'medium');
    assert.equal(explicitMedium.harness.effective.effortOverride, null);
    card('high');
    assert.throws(() => makePlan(project, config, env), /Effort mismatch.*implement/);
    card('medium');
    assert.throws(() => makePlan(project, config, { ...env, CLAUDE_CODE_EFFORT_LEVEL: 'high' }), /CLAUDE_CODE_EFFORT_LEVEL/);
    assert.throws(() => makePlan(project, config, { ...env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }), /arms differ in traffic/);
    assert.throws(() => makePlan(project, config, { ...env, DO_NOT_TRACK: '0' }), /arms differ in traffic/);
    assert.throws(() => makePlan(project, config, { ...env, ANTHROPIC_MODEL: 'haiku' }), /ANTHROPIC_MODEL/);
    const archonConfig = join(env.ARCHON_HOME, 'config.yaml');
    writeFileSync(archonConfig, 'assistants: {claude: {model: haiku}}');
    assert.throws(() => makePlan(project, config, env), /default Archon routing/);
    writeFileSync(archonConfig, '{}\n');
    assert.throws(() => makePlan(project, {
      ...config, subscription: { ...config.subscription, clientSha256: 'a'.repeat(64) },
    }, env), /pinned Claude boundary executable/);
    const settings = join(harnessConfig, 'settings.json');
    const original = readFileSync(settings);
    writeJson(settings, { ...JSON.parse(original), enabledPlugins: { 'hb-read-guard@skills-dir': true } });
    assert.throws(() => makePlan(project, config, env), /Claude settings/);
    writeFileSync(settings, original);
    const agents = join(project, '.claude/agents');
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, 'bulk-reader.md'), '---\nmodel: haiku\n---\n');
    assert.throws(() => makePlan(project, config, env), /workspace Claude route/);
    rmSync(join(agents, 'bulk-reader.md'));
    rmdirSync(agents);
    writeFileSync(installed, workflow(config.model));
    assert.throws(() => makePlan(project, config, env), /installed workflow/i);
    Object.assign(config.subscription.release, install('sub-2', '\n    plugins: [hb-read-guard@skills-dir]'));
    config.releaseId = 'sub-2';
    assert.throws(() => makePlan(project, config, env), /single model and route/);
  });
  await t.test('subscription preview authenticates the Archon executable and Claude provider', () => {
    const { project, config, env, archonBin, providerBin, providerReceipt } = subscriptionFixture('tools');
    const { archon } = makePlan(project, config, env).launch.harness;
    assert.equal(archon.executableSha256, sha256(readFileSync(archonBin)));
    assert.equal(archon.provider.receiptSha256, config.subscription.providerReceiptSha256);
    assert.equal(archon.provider.executableSha256, sha256(readFileSync(providerBin)));
    const executable = readFileSync(archonBin);
    writeFileSync(archonBin, 'different Archon');
    assert.throws(() => makePlan(project, config, env), /pinned Archon executable/);
    writeFileSync(archonBin, executable);
    const receipt = JSON.parse(readFileSync(providerReceipt, 'utf8'));
    writeJson(providerReceipt, { ...receipt, tag: 'v0.13.2' });
    assert.throws(() => makePlan(project, config, env), /pinned Archon Claude provider/);
    config.subscription.providerReceiptSha256 = sha256(readFileSync(providerReceipt));
    assert.throws(() => makePlan(project, config, env), /pinned Archon Claude provider/);
    writeJson(providerReceipt, receipt);
    config.subscription.providerReceiptSha256 = sha256(readFileSync(providerReceipt));
    writeFileSync(providerBin, 'different provider');
    assert.throws(() => makePlan(project, config, env), /pinned Archon Claude provider/);
  });
  await t.test('subscription preview rejects inherited Claude settings in the main checkout', () => {
    const { project, config, env, git } = subscriptionFixture('linked');
    const main = config.subscription.plainProject;
    const linked = join(TEST_TMP, 'linked-plain-worktree');
    git('-C', main, 'commit', '--allow-empty', '-m', 'Initialize plain fixture');
    git('-C', main, 'worktree', 'add', '--detach', linked, 'HEAD');
    config.subscription.plainProject = linked;
    assert.doesNotThrow(() => makePlan(project, config, env));
    writeJson(join(main, '.claude/settings.local.json'), { maxEffortLevel: 'low' });
    assert.throws(() => makePlan(project, config, env), /main-checkout local settings/);
  });
  await t.test('subscription preview binds the local origin and rejects added workflows and registered environment', () => {
    const { project, config, env, card, git, baseline, installed } = subscriptionFixture('checkout');
    const checkout = { ref: 'refs/heads/main', commit: baseline };
    assert.deepEqual(makePlan(relative(process.cwd(), project), config, env).launch.harness.checkout, checkout);
    const duplicate = join(dirname(installed), 'duplicate.yml');
    writeFileSync(duplicate, readFileSync(installed));
    assert.throws(() => makePlan(project, config, env), /Installed workflows differ/);
    rmSync(duplicate);
    const alias = join(dirname(installed), '..', 'extra');
    symlinkSync(dirname(installed), alias, 'junction');
    assert.throws(() => makePlan(project, config, env), /Installed workflows differ/);
    rmSync(alias);

    const databaseFile = join(env.ARCHON_HOME, 'archon.db');
    const sqlite = process.getBuiltinModule?.('node:sqlite');
    if (sqlite) {
      const db = new sqlite.DatabaseSync(databaseFile);
      try {
        db.exec('PRAGMA journal_mode = WAL');
        db.exec('CREATE TABLE remote_agent_codebase_env_vars (key TEXT, value TEXT)');
        assert.deepEqual(makePlan(project, config, env).launch.harness.checkout, checkout);
        db.prepare('INSERT INTO remote_agent_codebase_env_vars VALUES (?, ?)').run('ANTHROPIC_BASE_URL', 'fixture-value');
        assert.throws(() => makePlan(project, config, env), /^Error: Registered Archon project environment is not empty$/);
      } finally {
        db.close();
      }
    } else {
      writeFileSync(databaseFile, '');
      assert.throws(() => makePlan(project, config, env), /Cannot verify the registered Archon project environment/);
    }
    // Under Bun, closing the writer after makePlan's read-only connection leaves the -wal and -shm files behind.
    for (const file of [databaseFile, `${databaseFile}-wal`, `${databaseFile}-shm`]) rmSync(file, { force: true });

    const taskRef = 'refs/heads/hb/task/BENCH-1';
    git('push', 'origin', `HEAD:${taskRef}`);
    card('medium', { branch: 'hb/task/BENCH-1', baseline });
    assert.deepEqual(makePlan(project, config, env).launch.harness.checkout, { ref: taskRef, commit: baseline });
    git('switch', '-c', 'fixture-drift');
    writeJson(join(project, '.claude/settings.json'), { maxEffortLevel: 'low' });
    git('add', '.claude/settings.json');
    git('commit', '-m', 'Cap the effort on the fixture task branch');
    git('push', 'origin', `HEAD:${taskRef}`);
    git('switch', 'main');
    assert.throws(() => makePlan(project, config, env), /clean checkout of the selected local origin branch/);
    git('switch', '-c', 'groom-drift');
    git('push', 'origin', 'fixture-drift:refs/heads/groom-drift');
    card('medium');
    assert.throws(() => makePlan(project, config, env), /groom launch checkout.*main/);
  });
});

test('verifies singly and doubly quoted node IDs, including their model and route', () => {
  const choice = { provider: 'claude', model: 'local-model' };
  const source = workflow(choice.model).replace('id: review', 'id: "review"')
    .replace('id: build', "id: 'build'");
  assert.deepEqual(verifyRenderedModels({ task: source }, choice), {
    'task.build': choice, 'task.review': choice,
  });
  assert.throws(() => verifyRenderedModels({ task: source.replace('model: "local-model"', 'model: other') }, choice),
    /Model mismatch at task.review/);
  assert.throws(() => verifyRenderedModels({ task: source.replace('model: "local-model"', "'env': { ANTHROPIC_BASE_URL: http://other }") }, choice),
    /single model and route/);
  assert.throws(() => verifyRenderedModels({ task: source.replace('id: "review"', "id: &id review") }, choice),
    /single model and route/);
});

test('verifies command nodes and refuses nested workflow composition', () => {
  const choice = { provider: 'claude', model: 'local-model' };
  const source = workflow(choice.model);
  const command = source + '  - id: command-review\n    command: review\n';
  assert.deepEqual(verifyRenderedModels({ task: command }, choice)['task.command-review'], choice);
  assert.throws(() => verifyRenderedModels({ task: command + '    model: other\n' }, choice), /Model mismatch at task.command-review/);
  assert.throws(() => verifyRenderedModels({ task: command + '    env: { ANTHROPIC_BASE_URL: http://other }\n' }, choice),
    /single model and route/);
  assert.throws(() => verifyRenderedModels({
    task: source + `  - id: outer
    'loop_group':
      until_bash: "true"
      nodes:
        - id: inner
          prompt: review
          model: other
`,
  }, choice), /single model and route for task.outer/);
});

function stageSnapshot(dataset, instances, revision, base, snapshot) {
  const manifest = { dataset: 'swe-bench/swe-bench-verified', revision, adapter: 'harbor-swebench-v0.27.0', instances: {} };
  for (const id of instances) {
    const dir = join(dataset, id);
    for (const folder of ['environment', 'solution', 'tests']) mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, 'task.toml'), '');
    writeFileSync(join(dir, 'instruction.md'), id);
    writeFileSync(join(dir, 'environment/Dockerfile'), 'FROM staged\n');
    writeFileSync(join(dir, 'solution/solve.sh'), '#!/bin/bash\n');
    writeFileSync(join(dir, 'tests/test.sh'), '#!/bin/bash\n');
    writeJson(join(dir, 'tests/config.json'), {
      instance_id: id, base_commit: base, repo: 'example/project', problem_statement: id, FAIL_TO_PASS: ['test'], PASS_TO_PASS: [],
    });
    manifest.instances[id] = Object.fromEntries(
      ['task.toml', 'instruction.md', 'environment/Dockerfile', 'solution/solve.sh', 'tests/test.sh', 'tests/config.json']
        .map(path => [path, sha256(readFileSync(join(dir, path)))]),
    );
  }
  writeJson(snapshot, manifest);
  return { path: dataset, revision, snapshot, snapshotSha256: sha256(readFileSync(snapshot)) };
}

function subscriptionFixture(name) {
  const project = join(TEST_TMP, name), plainProject = join(TEST_TMP, `${name}-plain`);
  const plainConfig = join(TEST_TMP, `${name}-plain-config`), harnessConfig = join(TEST_TMP, `${name}-hb-config`);
  const archonHome = join(TEST_TMP, `${name}-archon`);
  const client = join(TEST_TMP, `${name}-claude`);
  const id = 'astropy__astropy-12907', model = 'claude-haiku-5-5', effort = 'medium';
  const dataset = stageSnapshot(join(TEST_TMP, `${name}-dataset`), [id],
    '78f471bf655a3137b2e8a75af1501690ec009ec3', 'd16bfe05a744909de4b27f5875fe0d4ed41ce607',
    join(TEST_TMP, `${name}-snapshot.json`));
  mkdirSync(plainProject);
  mkdirSync(archonHome);
  const executable = '#!/bin/sh\nexit 1\n';
  writeFileSync(client, executable, { mode: 0o700 });
  const env = { HOME: TEST_TMP, HB_HOME: join(TEST_TMP, `${name}-tools`), PATH: process.env.PATH, ARCHON_HOME: archonHome,
    CLAUDE_BIN_PATH: client, CLAUDE_CONFIG_DIR: plainConfig, HB_CLAUDE_CONFIG_DIR: harnessConfig,
    DO_NOT_TRACK: '1', DISABLE_AUTOUPDATER: '1' };
  const archonVersion = '0.14.0', archonCommit = '8def159a6b2c23e832a5283b4131cfffd9af9344';
  const platform = hostPlatform(), binary = process.platform === 'win32' ? 'archon.exe' : 'archon';
  const tool = { version: archonVersion, tag: `v${archonVersion}`, repo: 'coleam00/Archon', bin: { [platform]: binary },
    assets: { [platform]: { name: binary, sha256: sha256(executable) } } };
  const archonBin = toolPath('archon', tool, env);
  mkdirSync(dirname(archonBin), { recursive: true });
  writeFileSync(archonBin, executable, { mode: 0o700 });
  const receipt = JSON.parse(readFileSync(new URL('./fixtures/archon/provider-claude/receipt.json', import.meta.url)));
  const providerName = receipt.manifest.executable + (process.platform === 'win32' ? '.exe' : '');
  const providerBin = join(archonHome, 'plugins', providerName);
  const providerReceipt = join(archonHome, 'plugins/installed', receipt.id, 'receipt.json');
  writeJson(providerReceipt, { ...receipt, tag: `v${archonVersion}`, commit: archonCommit,
    descriptor: { ...receipt.descriptor, version: archonVersion }, files: [{ path: providerName, sha256: sha256(executable) }] });
  writeFileSync(providerBin, executable, { mode: 0o700 });
  for (const folder of [plainConfig, harnessConfig]) {
    writeJson(join(folder, 'settings.json'), {
      availableModels: [model], permissions: { deny: ['Agent'] },
    });
  }
  const taskCard = join(TEST_TMP, `${name}-card.json`);
  const card = (effort, claim = null) => writeJson(taskCard, {
    raw: `---\nid: BENCH-1\nintegration: main\neffort: ${effort}\n---\n`, derived: { id: 'BENCH-1', claim },
  });
  card('medium');
  const lockFingerprint = 'c'.repeat(64);
  const builder = { version: '0.12.241', fingerprint: 'd'.repeat(64), revision: 'e'.repeat(40),
    hostFingerprint: 'f'.repeat(64), source: `git:${'a'.repeat(64)}`, sourceContent: 'b'.repeat(64) };
  function install(id, override = '') {
    const dir = releasePath(project, id);
    const rendered = workflow(model).replace('nodes:', 'effort: medium\nnodes:')
      .replace('model: "', 'effort: medium\n    model: "');
    for (const name of ['hornbook-groom', 'hornbook-task']) {
      const file = `${name}/${name}.yaml`;
      const source = name === 'hornbook-task'
        ? rendered.replace('id: build\n    prompt: |\n      benchmark input',
          `id: implement\n    loop:\n      prompt: |\n        benchmark input${override}`)
        : rendered;
      for (const root of [join(dir, 'archon/hornbook'), join(project, '.archon/workflows/hornbook')]) {
        mkdirSync(join(root, name), { recursive: true });
        writeFileSync(join(root, file), `name: ${name}\n${source}`);
      }
    }
    writeJson(join(dir, 'archon/hornbook/.shared/identity.json'), { release: id, lockFingerprint, provider: 'claude', model, effort });
    const content = treeHash(dir);
    const pin = { id, content, lockFingerprint, builder };
    writeJson(join(dir, 'release.json'), { ...pin, tools: { archon: tool },
      archon: { provider: 'claude', model, effort, workflowPlugins: [] } });
    writeJson(join(project, '.hornbook/active.json'), { ...pin, release: id });
    return pin;
  }
  const pin = install('sub-1');
  const origin = join(TEST_TMP, `${name}-origin.git`);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-b', 'main', '--template=');
  git('init', '-b', 'main', '--template=', plainProject);
  git('config', 'user.name', 'Benchmark Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('-C', plainProject, 'config', 'user.name', 'Benchmark Fixture');
  git('-C', plainProject, 'config', 'user.email', 'fixture@example.invalid');
  git('add', '.');
  git('commit', '-m', 'Activate fixture');
  const baseline = git('rev-parse', 'HEAD');
  git('init', '--bare', '--template=', origin);
  git('remote', 'add', 'origin', origin);
  git('push', 'origin', 'main');
  const config = {
    dataset,
    releaseId: pin.id, provider: 'claude', model, mode: 'subscription-preview', count: 1, seed,
    perArm: { nanoUsd: 0, tokens: 2000, seconds: 60, cpus: 1, memoryMb: 2048 },
    subscription: { release: pin, taskCard, plainProject, clientSha256: sha256(executable), archonSha256: sha256(executable),
      providerReceiptSha256: sha256(readFileSync(providerReceipt)) },
    sources: { [id]: { path: '/fixture/source', verifierImage: `sha256:${'e'.repeat(64)}`, verifierSeconds: 120 } },
  };
  return { project, config, env, card, pin, install, harnessConfig, git, baseline, archonBin, providerBin, providerReceipt,
    installed: join(project, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml') };
}

test('plans a Harbor export before launch and atomically saves a release-specific score card', async t => {
  const dataset = join(TEST_TMP, 'dataset');
  for (const id of ids) {
    mkdirSync(join(dataset, id), { recursive: true });
    writeFileSync(join(dataset, id, 'task.toml'), '');
    writeFileSync(join(dataset, id, 'instruction.md'), id);
  }
  const releaseId = 'bench-1';
  const model = 'local-model';
  const release = releasePath(TEST_TMP, releaseId);
  for (const name of ['hornbook-groom', 'hornbook-task']) {
    const dir = join(release, 'archon/hornbook', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.yaml`), workflow(model));
  }
  const lockFingerprint = 'c'.repeat(64);
  writeJson(join(release, 'archon/hornbook/.shared/identity.json'), { release: releaseId, lockFingerprint });
  const content = treeHash(release);
  writeJson(join(release, 'release.json'), { id: releaseId, content, lockFingerprint, archon: { provider: 'claude', model } });
  const config = {
    dataset: { path: dataset, revision: 'b'.repeat(40) }, releaseId, provider: 'claude', model, gateway: 'http://internal:8000',
    count: 2, seed, mode: 'local', perArm: { nanoUsd: 0, tokens: 2000, seconds: 60, cpus: 1, memoryMb: 2048 },
  };
  const plan = makePlan(TEST_TMP, config);
  assert.deepEqual(plan.ids, selectTasks(ids, 2, seed));
  assert.equal(plan.release.content, content);
  assert.equal(plan.release.lockFingerprint, lockFingerprint);
  assert.equal(plan.release.gateway, 'http://internal:8000');
  assert.equal(plan.estimatedMaxUsd, 0);
  assert.throws(() => makePlan(TEST_TMP, { ...config, model: 'wrong' }), /Model mismatch/);
  assert.throws(() => makePlan(TEST_TMP, { ...config, gateway: 'http://user:password@internal:8000' }), /without credentials/);

  const results = {
    [plan.ids[0]]: { plain: { ...scored(false), nanoUsd: 0, rawLog: 'private text' }, harness: scored(true) },
    [plan.ids[1]]: { plain: scored(false), harness: scored(true) },
  };
  const root = join(TEST_TMP, 'scorecards');
  const file = saveComparison(root, 'fixture', plan, results);
  assert.equal(file, join(root, releaseId, content, 'heavy-fixture.json'));
  const written = readFileSync(file, 'utf8');
  const report = JSON.parse(written);
  assert.equal(report.analysis.mean, 1);
  assert.equal(report.analysis.inconclusive, true);
  assert.equal(report.attempts[plan.ids[0]].plain.nanoUsd, 0);
  assert.equal(report.attempts[plan.ids[0]].harness.nanoUsd, null);
  assert.doesNotMatch(written, /private text/);
  assert.throws(() => saveComparison(root, 'fixture', plan, results), /EEXIST/);
  assert.deepEqual(readdirSync(join(root, releaseId, content)), ['heavy-fixture.json']);

  const base = 'd'.repeat(40);
  const image = `sha256:${'e'.repeat(64)}`;
  const local = {
    ...config, gateway: 'http://benchmark-gateway:8000', authorizationSeconds: 120, solverImage: image,
    gatewayService: { image, argv: ['local-server'], cpus: 1, memoryMb: 1024 },
    dataset: stageSnapshot(dataset, ids, config.dataset.revision, base, join(TEST_TMP, 'snapshot.json')),
    sources: Object.fromEntries(ids.map(id => [id, { path: '/fixture/source', verifierImage: image, verifierSeconds: 120 }])),
  };
  const admission = admitLocal(TEST_TMP, local);
  assert.deepEqual(admission.instances.map(({ id, base, instruction }) => [id, base, instruction]), plan.ids.map(id => [id, base, id]));
  assert.equal(admission.plan.dataset.snapshotSha256, local.dataset.snapshotSha256);
  assert.deepEqual(admission.plan.grading, { method: 'harbor' });
  assert.throws(() => admitLocal(TEST_TMP, { ...local, dataset: { ...local.dataset, revision: 'f'.repeat(40) } }), /snapshot identity/);
  const unselected = ids.find(id => !plan.ids.includes(id));
  writeFileSync(join(dataset, unselected, 'instruction.md'), 'Changed unselected issue');
  assert.throws(() => admitLocal(TEST_TMP, local), /export digest mismatch/);
  writeFileSync(join(dataset, unselected, 'instruction.md'), unselected);
  writeFileSync(join(dataset, plan.ids[0], 'instruction.md'), 'Changed issue');
  assert.throws(() => admitLocal(TEST_TMP, local), /export digest mismatch/);

  await t.test('subscription preview requires the pinned active release', () => {
    const { project, config, env, pin, install } = subscriptionFixture('active');
    const preview = makePlan(project, config, env);
    assert.deepEqual(preview.release.builder, pin.builder);
    assert.equal(preview.release.content, pin.content);
    assert.equal(preview.launch.plain.configSource, 'CLAUDE_CONFIG_DIR');
    assert.equal(preview.launch.harness.configSource, 'HB_CLAUDE_CONFIG_DIR');
    assert.notEqual(preview.launch.plain.configSha256, preview.launch.harness.configSha256);
    assert.ok(preview.launch.plain.args.includes('claude-haiku-5-5'));
    assert.equal(preview.launch.harness.bindings['hornbook-task/hornbook-task.yaml.implement'].effort, 'medium');
    assert.throws(() => admitLocal(project, { ...local, ...config }), /bounded local Claude Code/);
    install('sub-2');
    assert.throws(() => makePlan(project, config, env), /pinned active release/);
  });
  await t.test('subscription preview binds grading to authenticated snapshot content', () => {
    const { project, config, env } = subscriptionFixture('snapshot');
    const preview = makePlan(project, config, env);
    assert.equal(preview.dataset.snapshotSha256, config.dataset.snapshotSha256);
    assert.deepEqual(validateStagedInputs(config, preview).map(({ id }) => id), preview.ids);
    const [id] = preview.ids;
    const source = config.sources[id];
    for (const change of [{ verifierImage: `sha256:${'f'.repeat(64)}` }, { verifierSeconds: source.verifierSeconds + 1 }]) {
      const changed = { ...config, sources: { [id]: { ...source, ...change } } };
      const pins = structuredClone(preview.instances);
      assert.throws(() => validateStagedInputs(changed, preview), /Verifier inputs differ from the subscription preview/);
      assert.deepEqual(preview.instances, pins);
    }
    const { snapshot, path } = config.dataset;
    const changedSnapshot = readFileSync(snapshot, 'utf8') + '\n';
    writeFileSync(snapshot, changedSnapshot);
    assert.throws(() => makePlan(project, config, env), /Dataset snapshot digest mismatch/);
    config.dataset.snapshotSha256 = sha256(changedSnapshot);
    assert.throws(() => validateStagedInputs(config, preview), /Dataset snapshot digest differs from the subscription preview/);
    const instruction = join(path, preview.ids[0], 'instruction.md');
    writeFileSync(instruction, 'Changed issue');
    assert.throws(() => makePlan(project, config, env), /Staged export digest mismatch/);
  });
  await t.test('validates staged verifier inputs without solver admission', () => {
    writeFileSync(join(dataset, plan.ids[0], 'instruction.md'), plan.ids[0]);
    const verifierInputs = { dataset: local.dataset, sources: local.sources };
    assert.deepEqual(validateStagedInputs(verifierInputs, {
      ...plan, mode: 'subscription-preview', dataset: admission.plan.dataset, instances: admission.plan.instances,
    }), admission.instances);
  });
  await t.test('staged exports accept only the native separator and exact file list', t => {
    const read = fs.readdirSync;
    const native = path.sep;
    const validate = () => validateStagedInputs(local, plan);
    for (const separator of ['/', '\\']) {
      let alter = entries => entries;
      t.mock.property(path, 'sep', separator);
      t.mock.method(fs, 'readdirSync', (root, options) => {
        const entries = read(root, options);
        return options.recursive ? alter(entries.map(name => name.replaceAll(native, separator))) : entries;
      });
      try {
        syncBuiltinESMExports();
        assert.deepEqual(validate(), admission.instances);
        alter = entries => [...entries, 'extra'];
        assert.throws(validate, /Staged export files do not match/);
        if (separator === '/') {
          alter = entries => entries.map(name => name.replace('/', '\\'));
          assert.throws(validate, /Staged export files do not match/);
        }
      } finally {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      }
    }
  });
});

const reportTests = { FAIL_TO_PASS: ['test'], PASS_TO_PASS: [] };
function verifierReport(id, resolved) {
  const report = {
    [id]: {
      patch_is_None: false, patch_exists: true, patch_successfully_applied: true, resolved,
      tests_status: { FAIL_TO_PASS: { success: resolved ? ['test'] : [], failure: resolved ? [] : ['test'] },
        PASS_TO_PASS: { success: [], failure: [] } },
    },
  };
  return { status: 'exited', stdout: `${Number(!resolved)}\n${Number(resolved)}\n${JSON.stringify(report)}` };
}

test('waits for actual operator authorization before either timer and grades both arms for the selected instance', async () => {
  const [id, other] = ids;
  const steps = [];
  let permit;
  const settings = {
    withSolver: async use => use({}),
    prepare(container, arm) {
      steps.push(`prepare ${arm}`);
      return { start: () => steps.push(`timer ${arm}`) };
    },
    authorize: async () => new Promise(resolve => { permit = resolve; }),
    probe: () => steps.push('probe'),
    solve(project, arm) { steps.push(`solve ${arm}`); return { patch: arm, inputTokens: 4 }; },
    grade: patch => validatedScore(id, verifierReport(id, patch === 'harness'), reportTests),
    now: () => 0,
  };
  const waiting = runPair(settings);
  assert.deepEqual(steps, ['prepare harness']);
  permit();
  const result = await waiting;
  assert.deepEqual(steps, ['prepare harness', 'probe', 'timer harness', 'solve harness',
    'prepare plain', 'probe', 'timer plain', 'solve plain']);
  assert.equal(result.attempts.harness.success, true);
  assert.equal(result.attempts.plain.success, false);
  assert.equal(result.attempts.plain.inputTokens, 4);
  assert.match(result.evidence.plain, /^[a-f0-9]{64}$/);
  const excluded = comparePairs([id], { [id]: {
    harness: validatedScore(id, { status: 'agent-failure' }, reportTests),
    plain: validatedScore(id, verifierReport(other, false), reportTests),
  } }, seed, { plumbing: true });
  assert.deepEqual(excluded.excluded, [{ id, plain: 'verifier-report', harness: 'verifier-setup' }]);
  assert.equal(excluded.potentialBias, true);
  assert.equal(excluded.inconclusive, true);
  assert.deepEqual(validatedScore(id, { status: 'exited', stdout: '1\n0\n' }, reportTests),
    { status: 'infrastructure-failure', reason: 'verifier-report' });
  const contradictory = verifierReport(id, true);
  contradictory.stdout = contradictory.stdout.replace(/^0\n1\n/, '1\n0\n').replace('"resolved":true', '"resolved":false');
  assert.deepEqual(validatedScore(id, contradictory, reportTests), { status: 'infrastructure-failure', reason: 'verifier-report' });
  assert.deepEqual(validatedScore(id, contradictory, { ...reportTests, PASS_TO_PASS: ['omitted'] }),
    { status: 'infrastructure-failure', reason: 'verifier-report' });
  assert.deepEqual(validatedScore(id, verifierReport(id, false), { ...reportTests, FAIL_TO_PASS: ['test', 'omitted'] }),
    { status: 'infrastructure-failure', reason: 'verifier-report' });
  const partial = await runPair({
    ...settings, authorize: () => ({}),
    prepare(container, arm) {
      if (arm === 'plain') throw new Error('solver image missing');
      return settings.prepare(container, arm);
    },
  });
  assert.equal(partial.attempts.harness.success, true);
  assert.deepEqual(partial.attempts.plain, { status: 'infrastructure-failure', reason: 'launch' });
  assert.equal(comparePairs([id], { [id]: partial.attempts }, seed).potentialBias, true);
  steps.length = 0;
  assert.deepEqual(await runPair({ ...settings, authorize: () => { throw new Error('operator declined'); } }), {
    stopped: true, evidence: {}, attempts: { harness: { status: 'infrastructure-failure', reason: 'authorization' } },
  });
  assert.deepEqual(steps, ['prepare harness']);
});

test('keeps completed pairs in a score card when the next authorization stops', async () => {
  const plan = { ids, seed, mode: 'local', release: { id: 'authorization', content: 'a'.repeat(64) } };
  const visited = [];
  const launched = [];
  const { file, stopped } = await runner.runBatch(join(TEST_TMP, 'stopped-pairs'), plan, ids.map(id => ({ id })), ({ id }) => {
    visited.push(id);
    return runPair({
      withSolver: use => use({}),
      prepare: () => ({ start() {} }),
      authorize: () => { if (id === ids[1]) throw new Error('operator declined'); },
      probe() {},
      solve: (_, arm) => { launched.push([id, arm]); return { patch: arm }; },
      grade: patch => ({ ...scored(patch === 'harness'), reportSha256: 'b'.repeat(64) }),
    });
  });
  const card = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(stopped, ids[1]);
  assert.deepEqual(visited, ids.slice(0, 2));
  assert.deepEqual(launched, [[ids[0], 'harness'], [ids[0], 'plain']]);
  assert.equal(card.analysis.completed, 1);
  assert.equal(card.analysis.mean, 1);
  assert.equal(card.analysis.potentialBias, true);
  assert.deepEqual(card.analysis.excluded, [
    { id: ids[1], plain: 'missing attempt', harness: 'authorization' },
    { id: ids[2], plain: 'missing attempt', harness: 'missing attempt' },
  ]);
  assert.equal(card.plan.evidence[ids[0]].reports.harness, 'b'.repeat(64));
});

test('dispatches pending SIGINT between arms, between pairs and before success', { skip: process.platform === 'win32' }, () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { runBatch, runPair } from ${JSON.stringify(new URL('../benchmarks/heavy/run.mjs', import.meta.url).href)};
    const [root] = process.argv.slice(1);
    const ids = ['first', 'second'];
    for (const point of ['harness', 'plain', 'teardown']) {
      const controller = new AbortController();
      const stop = () => controller.abort(new Error('Benchmark interrupted'));
      process.once('SIGINT', stop);
      const interrupt = () => process.kill(process.pid, 'SIGINT');
      const plan = { ids, seed: 'signal', mode: 'local', release: { id: point, content: 'a'.repeat(64) } };
      const visits = [];
      const launched = [];
      await assert.rejects(runBatch(root, plan, ids.map(id => ({ id })), ({ id }, _, signal) => {
        visits.push(id);
        return runPair({
          signal,
          withSolver: use => use({}),
          prepare: () => ({ start() {} }),
          authorize() {},
          probe() {},
          solve(_, arm) {
            launched.push(arm);
            if (id === ids[0] && arm === point) interrupt();
            return { patch: arm };
          },
          grade: () => ({ status: 'scored', success: true }),
        });
      }, { signal: controller.signal, async route(use) {
        await use();
        if (point === 'teardown') interrupt();
      } }), error => {
        assert.match(error.message, /Benchmark interrupted/);
        const file = error.message.match(/Partial score card: (.+)/)[1];
        const card = JSON.parse(readFileSync(file, 'utf8'));
        assert.equal(card.attempts.first.harness.success, true);
        assert.equal(card.analysis.completed, { harness: 0, plain: 1, teardown: 2 }[point]);
        return true;
      });
      assert.equal(visits.length, point === 'teardown' ? 2 : 1);
      assert.equal(launched.length, { harness: 1, plain: 2, teardown: 4 }[point]);
    }
  `, join(TEST_TMP, 'pending-signals')], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
});

test('saves completed pairs and stops before the next pair when a route probe is interrupted', async () => {
  const plan = { ids, seed, mode: 'local', release: { id: 'interrupted', content: 'a'.repeat(64) } };
  const root = join(TEST_TMP, 'interrupted-pairs');
  const controller = new AbortController();
  const interruption = new Error('Benchmark interrupted');
  const signals = [];
  const solved = [];
  await assert.rejects(runner.runBatch(root, plan, ids.map(id => ({ id })), ({ id }, _, signal) => {
    signals.push(signal);
    return runPair({
      withSolver: use => use({}),
      prepare: () => ({ start() {} }),
      authorize() {},
      async probe() {
        if (id !== ids[1]) return;
        await Promise.resolve();
        controller.abort(interruption);
        (signal ?? controller.signal).throwIfAborted();
      },
      solve: (_, arm) => { solved.push([id, arm]); return { patch: arm }; },
      grade: patch => ({ ...scored(patch === 'harness'), reportSha256: 'b'.repeat(64) }),
    });
  }, { signal: controller.signal }), /Benchmark interrupted.*Partial score card:/s);
  assert.equal(signals.length, 2);
  assert.ok(signals.every(signal => signal instanceof AbortSignal && signal !== controller.signal));
  assert.notEqual(signals[0], signals[1]);
  assert.deepEqual(solved, [[ids[0], 'harness'], [ids[0], 'plain']]);
  const dir = join(root, plan.release.id, plan.release.content);
  const [file] = readdirSync(dir);
  const card = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  assert.equal(card.analysis.completed, 1);
  assert.equal(card.plan.evidence[ids[0]].reports.harness, 'b'.repeat(64));
  assert.equal(card.attempts[ids[1]].harness.reason, 'isolation');
});

test('writes a partial score card and still reports a cleanup failure in a later pair', async () => {
  const plan = { ids, seed, mode: 'local', release: { id: 'cleanup', content: 'a'.repeat(64) } };
  const root = join(TEST_TMP, 'cleanup-pairs');
  const failure = Object.assign(new Error('Docker container hb-heavy-fixture cleanup could not be verified'), { cleanup: true });
  const visited = [];
  await assert.rejects(runner.runBatch(root, plan, ids.map(id => ({ id })), ({ id }) => {
    visited.push(id);
    let tick = 0;
    return runPair({
      withSolver: use => use({}),
      prepare: () => ({ start() {} }),
      authorize() {},
      probe() {},
      solve: (_, arm) => ({ patch: arm, inputTokens: 12, outputTokens: 3 }),
      now: () => 50 * tick++,
      grade: patch => {
        if (id === ids[1] && patch === 'plain') throw failure;
        return scored(patch === 'harness');
      },
    });
  }), error => error.cleanup === true && /hb-heavy-fixture.*Partial score card:/s.test(error.message));
  const dir = join(root, plan.release.id, plan.release.content);
  const [file] = readdirSync(dir);
  const card = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  assert.deepEqual(visited, ids.slice(0, 2));
  assert.equal(card.analysis.completed, 1);
  assert.equal(card.analysis.potentialBias, true);
  assert.equal(card.attempts[ids[1]].harness.success, true);
  assert.deepEqual(card.attempts[ids[1]].plain, {
    status: 'infrastructure-failure', reason: 'cleanup',
    wallMs: 50, inputTokens: 12, outputTokens: 3, nanoUsd: 0,
  });
  assert.equal(card.analysis.excluded[0].plain, 'cleanup');
});

test('keeps known solver metrics when removing its container fails', async () => {
  const cleanupError = Object.assign(new Error('Container cleanup could not be verified'), { cleanup: true });
  let tick = 0;
  const pair = await runPair({
    withSolver: async use => { await use({}); throw cleanupError; },
    prepare: () => ({ start() {} }),
    authorize() {},
    probe() {},
    solve: () => ({ patch: 'candidate', inputTokens: 12, outputTokens: 3 }),
    now: () => 50 * tick++,
    grade: assert.fail,
  });
  assert.equal(pair.cleanupError, cleanupError);
  assert.deepEqual(pair.attempts, { harness: {
    status: 'infrastructure-failure', reason: 'cleanup', wallMs: 50, inputTokens: 12, outputTokens: 3, nanoUsd: 0,
  } });
});

test('reports the saved card and authorization stop even when route teardown fails', async () => {
  const [id] = ids;
  const plan = { ids: [id], seed, mode: 'local', release: { id: 'route-cleanup', content: 'a'.repeat(64) } };
  const root = join(TEST_TMP, 'route-cleanup');
  const cleanupError = Object.assign(new Error('Docker network cleanup could not be verified'), { cleanup: true });
  await assert.rejects(runner.runBatch(root, plan, [{ id }], () => runPair({
    withSolver: use => use({}),
    prepare: () => ({ start: assert.fail }),
    authorize: () => { throw new Error('operator declined'); },
    probe: assert.fail, solve: assert.fail, grade: assert.fail,
  }), {
    async route(use) {
      await use();
      throw cleanupError;
    },
  }), error => {
    assert.equal(error.cleanup, true);
    assert.match(error.message, /Docker network cleanup could not be verified/);
    assert.ok(error.message.includes(`Operator authorization stopped at ${id}`));
    const file = error.message.match(/Partial score card: (.+)/)[1];
    const card = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(card.attempts[id].harness.reason, 'authorization');
    return true;
  });
});

test('excludes a Docker exec launch failure and counts a failure from a started Claude session', async () => {
  const [id] = ids;
  let execution = { code: 126, stdout: '' };
  const settings = {
    withSolver: use => use({}),
    prepare: () => ({ start() {}, invoke: () => execution, timedGit: assert.fail }),
    authorize() {},
    probe() {},
    solve: (project, arm) => arm === 'harness' ? { patch: 'candidate' }
      : runner.solvePlain(project, { instruction: 'Fix the issue' }, { model: 'fixture-model' }),
    grade: () => scored(true),
  };
  let pair = await runPair(settings);
  let comparison = comparePairs([id], { [id]: pair.attempts }, seed);
  assert.equal(comparison.completed, 0);
  assert.deepEqual(comparison.excluded, [{ id, plain: 'launch' }]);
  execution = { code: 1, stdout: '', stderr: 'Error response from daemon: No such container' };
  pair = await runPair(settings);
  assert.equal(pair.attempts.plain.status, 'infrastructure-failure');
  execution = { code: 1, stdout: JSON.stringify({ type: 'result', is_error: true }) };
  pair = await runPair(settings);
  comparison = comparePairs([id], { [id]: pair.attempts }, seed);
  assert.equal(pair.attempts.plain.status, 'agent-failure');
  assert.equal(comparison.completed, 1);
});

test('initializes the disposable ledger as the setup actor and stages only owned ignored files by force', () => {
  const base = 'a'.repeat(40);
  const plan = { release: { id: 'bench-1', gateway: 'http://benchmark-gateway:8000' }, model: 'local', perArm: { seconds: 1 } };
  const calls = [];
  const container = { exec(argv) {
    const command = argv.findIndex(arg => ['hb', 'git', 'node'].includes(arg));
    const args = command < 0 ? argv : argv.slice(command);
    calls.push(args);
    let stdout = '';
    if (args[1] === 'rev-parse') stdout = base + '\n';
    if (args[0] === 'node') stdout = JSON.stringify(['.hornbook/bin/task.mjs']);
    if (args[0] === 'hb') stdout = JSON.stringify({ id: plan.release.id });
    return { code: 0, stdout };
  } };
  stageSolver(container, '', { base, instruction: 'Fix the selected issue.' }, plan, Buffer.from('archive'));
  assert.ok(calls.some(args => args.join(' ') === 'hb task init --prefix BENCH --as claude:benchmark-coordinator --json'));
  assert.ok(calls.some(args => args.join(' ') === 'git --literal-pathspecs add --force -- .hornbook/bin/task.mjs'));
});

test('transfers non-UTF-8 Git patch bytes from the solver to verifier stdin', () => {
  const [id] = ids;
  const base = 'a'.repeat(40);
  const instance = { id, base, instruction: 'Fix it', source: { verifierImage: 'image', verifierSeconds: 10 }, expected: reportTests };
  const plan = { release: { gateway: 'http://benchmark-gateway:8000' }, model: 'local', perArm: { seconds: 10, cpus: 1, memoryMb: 256 } };
  const bytes = Buffer.concat([Buffer.from('diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+'), Buffer.from([0xe9, 10])]);
  const container = { exec(argv, options) {
    if (argv.includes('rev-parse')) return { code: 0, stdout: base + '\n' };
    if (argv.includes('diff')) return { code: 0, stdout: options.binary ? bytes : bytes.toString('utf8') };
    return { code: 0, stdout: '' };
  } };
  const project = stageSolver(container, Buffer.alloc(0), instance, plan);
  project.start();
  const patch = project.timedGit('diff', '--cached', '--binary', base, '--');
  assert.deepEqual(patch, bytes);
  let phase = 0;
  assert.equal(verify(instance, plan, patch, ({ input }) => {
    if (phase++ === 0) {
      assert.deepEqual(input, bytes);
      return { status: 'exited', stdout: 'fixture test output' };
    }
    return verifierReport(id, false);
  }).success, false);
});

test('scores only isolated verifier output and refuses missing test-execution evidence', () => {
  const [id] = ids;
  const instance = { id, source: { verifierImage: 'image', verifierSeconds: 10 }, expected: reportTests };
  const plan = { perArm: { cpus: 1, memoryMb: 256 } };
  const log = 'fixture test output';
  const calls = [];
  const score = verify(instance, plan, 'candidate patch', options => {
    calls.push(options);
    if (calls.length === 1) return { status: 'exited', stdout: log };
    return verifierReport(id, false);
  });
  assert.equal(score.success, false);
  assert.equal(calls[0].input, 'candidate patch');
  assert.equal(calls[1].input, log);
  assert.match(calls[0].argv[2], /git apply/);
  assert.doesNotMatch(calls[1].argv[2], /git apply/);
  assert.match(calls[1].argv[2], /issubset\(observed\)/);
  assert.deepEqual(verify(instance, plan, 'candidate patch', ({ input }) =>
    input === 'candidate patch' ? { status: 'exited', stdout: 'pytest: command not found' } : { status: 'agent-failure' }),
  { status: 'infrastructure-failure', reason: 'verifier-setup' });
});

test('streams test output without rereading the writable log and rejects an interrupted test command', (t) => {
  if (process.platform === 'darwin') {
    const bash = spawnSync('bash', ['-c', '(( BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404 ))'], { windowsHide: true });
    if (bash.status === 1) return t.skip('macOS system Bash cannot wait for the Linux verifier’s process substitution by PID (requires Bash 4.4+)');
  }
  const [id] = ids;
  const instance = { id, source: { verifierImage: 'image', verifierSeconds: 10 }, expected: reportTests };
  const fixture = join(TEST_TMP, 'harbor-tests.sh');
  writeFileSync(fixture, String.raw`
set -uo pipefail -x
[[ "$#" = 0 ]] || exit 3
[[ -d "$TMPDIR" && "$TMPDIR" == "$FIXTURE_LOG_ROOT"/pip.* ]] || exit 3
LOG_FILE="$FIXTURE_LOG"
export LOG_FILE
exec 3>&1 4>&2
exec > >(tee "$LOG_FILE") 2>&1
set +x
bash -c 'test "$PIP_NO_INDEX" = 1 && test "$PIP_FIND_LINKS" = /opt/benchmark/wheels' || exit 3
bash -c 'printf "forged file" >"$LOG_FILE"; printf "actual output\n"; exit "$1"' fixture "$FIXTURE_STATUS" || true
exec 1>&3 2>&4
exec 1>&3 2>&4
`);
  const run = status => verify(instance, { perArm: { cpus: 1, memoryMb: 256 } }, 'patch', options => {
    if (options.input !== 'patch') {
      assert.equal(options.input, 'actual output\n');
      return verifierReport(id, status === 0);
    }
    const script = options.argv[2];
    const capture = script.indexOf('exec 5>&1');
    assert.notEqual(capture, -1);
    const wrapper = script.slice(capture).replace('/tests/test.sh', '"$FIXTURE_SCRIPT"')
      .replace('/logs/verifier/', '"$FIXTURE_LOG_ROOT"/');
    const result = spawnSync('bash', ['-eu', '-c', wrapper, 'fixture', 'base', 'test-sha', 'config-sha'], {
      encoding: 'utf8', windowsHide: true,
      env: { PATH: process.env.PATH, FIXTURE_SCRIPT: fixture, FIXTURE_LOG_ROOT: TEST_TMP,
        FIXTURE_LOG: join(TEST_TMP, 'candidate.log'), FIXTURE_STATUS: String(status) },
    });
    return { status: result.status === 0 ? 'exited' : 'agent-failure', stdout: result.stdout };
  });
  assert.equal(run(0).success, true);
  assert.equal(run(1).success, false);
  assert.deepEqual(run(2), { status: 'infrastructure-failure', reason: 'verifier-setup' });
  assert.deepEqual(run(143), { status: 'infrastructure-failure', reason: 'verifier-setup' });
});

test('a verifier PID 1 which ignores SIGTERM cannot prevent forced removal', () => {
  const id = 'c'.repeat(64);
  let running = false;
  const docker = (args, options) => {
    if (args[0] === 'create') return { code: 0, stdout: id };
    if (args[0] === 'inspect') return { code: 0, stdout: JSON.stringify([sandboxInfo()]) };
    if (args[0] === 'start') {
      running = true;
      assert.equal(options.timeout, 1000);
      assert.equal(options.killSignal, 'SIGKILL', 'an attached client forwards SIGTERM to PID 1 and waits');
      return { code: null, timeout: true };
    }
    assert.deepEqual(args, ['rm', '--force', '--volumes', id]);
    running = false;
    return { code: 0 };
  };
  assert.deepEqual(runSandbox({ image: `sha256:${id}`, argv: ['/bin/sh', '-c', "trap '' TERM; exec sleep infinity"],
    cpus: 1, memoryMb: 256, seconds: 1 }, docker), { status: 'timeout' });
  assert.equal(running, false);
});

test('failed Docker creation attempts cleanup by name and distinguishes absent resources from daemon errors', async () => {
  const options = { image: `sha256:${'c'.repeat(64)}`, argv: ['serve'], cpus: 1, memoryMb: 256, seconds: 1 };
  for (const kind of ['container', 'network']) {
    for (const absent of [false, true]) {
      let name;
      let removed;
      const docker = args => {
        if (args.includes('create')) {
          name = kind === 'network' ? args.at(-1) : args[args.indexOf('--name') + 1];
          return { code: null, timeout: true };
        }
        if (args.includes('rm')) removed = args.at(-1);
        return { code: 1, stderr: absent ? `Error response from daemon: No such ${kind}: ${name}\n` : 'Cannot connect to the Docker daemon' };
      };
      const run = async () => kind === 'network' ? withLocalRoute({ gateway: options, solver: options }, assert.fail, docker)
        : runSandbox(options, docker);
      await assert.rejects(run, error => {
        assert.equal(removed, name);
        assert.equal(Boolean(error.cleanup), !absent);
        if (!absent) assert.ok(error.message.includes(`${kind} ${name}`));
        return true;
      });
    }
  }
});

test('counts a refused Hornbook task save or goal-fit as an unsuccessful harness arm', () => {
  const id = 'BENCH-1';
  for (const refused of ['save', 'goal-fit']) {
    const project = {
      hb(command, operation) {
        assert.equal(command, 'task');
        if (operation === refused) throw new Error('gate refused');
        if (operation === 'show') return { file: 'tasks/bench-1.md', raw: renderSkeleton({ id }) };
        assert.equal(operation, 'save');
        return {};
      },
      invoke: () => ({ code: 0 }),
    };
    const result = solveHarness(project, { instruction: 'Fix the selected issue.' }, {}, { id, grants: {} }, {});
    assert.deepEqual(result.failure, { status: 'gate-failure', reason: 'groom' });
  }
});

test('excludes a harness Docker exec failure before groom starts or returns a verdict', async () => {
  const [instanceId] = ids;
  const id = 'BENCH-1';
  const base = 'a'.repeat(40);
  const operator = 'human:operator';
  const actor = 'claude:bench';
  const role = { holder: operator, actors: [actor], via: { [actor]: '123-delegation-abc.json' } };
  const card = { file: 'tasks/bench-1.md', raw: renderSkeleton({ id }),
    roles: { owner: role, po: role, coordinator: role, implementer: { holder: actor } } };
  const ok = (value = {}) => ({ code: 0, stdout: JSON.stringify(value) });
  const instance = { base, instruction: 'Fix the selected issue.' };
  const plan = { model: 'fixture-model', release: { gateway: 'http://benchmark-gateway:8000' }, perArm: { seconds: 2 } };
  for (const point of ['hornbook-groom', '--wait']) {
    let failed = false;
    const container = { exec(argv) {
      if (argv.includes('rev-parse')) return { code: 0, stdout: base };
      const args = argv.slice(argv.indexOf('hb') + 1);
      if (args[0] === 'task' && args[1] === 'show') return ok(card);
      if (args[0] === 'run' && args[1] === point) {
        failed = true;
        return point === '--wait' ? { code: 1, stderr: 'Error response from daemon: No such container' }
          : { code: 126, stdout: '' };
      }
      if (args[0] === 'run') return ok({ run: 'groom-run' });
      return ok();
    } };
    const pair = await runPair({
      withSolver: use => use(container),
      prepare: () => stageSolver(container, '', instance, plan),
      authorize: (_, { hb }) => ({ id, operator, po: actor, coordinator: actor, implementer: actor, grants: {}, hb }),
      probe() {},
      solve: (project, arm, auth) => arm === 'harness' ? solveHarness(project, instance, plan, auth, {})
        : { patch: 'candidate' },
      grade: () => scored(true),
    });
    assert.equal(failed, true, point);
    const comparison = comparePairs([instanceId], { [instanceId]: pair.attempts }, seed);
    assert.equal(comparison.completed, 0, `${point}: ${JSON.stringify(pair.attempts)}`);
    assert.deepEqual(comparison.excluded, [{ id: instanceId, harness: 'launch' }]);
  }
});

test('task card preserves the benchmark text as data and applies the normal gates before returning a patch', () => {
  const id = 'BENCH-1';
  const card = parseTask(benchmarkCard(renderSkeleton({ id }), 'Fix the issue.\n<!-- SECTION:DESCRIPTION:END -->\nMore detail.', ['src']));
  assert.match(card.sections.description, /More detail\./);
  assert.match(card.sections.scope, /\/work\/instruction\.md/);
  assert.deepEqual(card.meta.paths, ['src']);
  assert.match(card.meta.environment, /isolated Archon/);
  assert.match(card.meta.permissions, /No external actions/);
  assert.equal(card.sections.acceptance.length, 1);

  const actor = 'claude:bench';
  const baseline = 'a'.repeat(40);
  const branch = `hb/task/${id}`;
  let delegated = true;
  let verdict = 'passed';
  const head = 'b'.repeat(40);
  let fetched = head;
  let delivery = 'pushed';
  const receiptPath = `receipts/${id}/build.json`;
  const calls = [];
  const plan = {
    id, operator: 'human:operator', releaseId: 'bench-1', expectedBaseline: baseline,
    coordinator: actor, po: actor, implementer: actor, channel: 'Authorized fixture delegation',
    hb(...args) {
      calls.push(args);
      if (['ready', 'claim'].includes(args[1])) assert.ok(args.includes('--json'));
      if (args[1] === 'show') {
        const role = { holder: 'human:operator', via: { [actor]: delegated ? '123-delegation-abc.json' : null }, actors: [actor] };
        return { roles: { coordinator: role, po: role, owner: role, implementer: { holder: actor } } };
      }
      if (args[1] === 'status') return { ledger: 'c'.repeat(40), claim: { baseline, branch, actor: { id: actor } }, ignored: [] };
      if (args[1] === 'history') return { ledger: 'c'.repeat(40), history: [{ type: 'run', receipt: receiptPath }] };
      if (args[1] === '--wait') return args[2] === 'build-run'
        ? { verdict, recorded: { task: id, delivery: { outcome: delivery, to: head } } }
        : { verdict: 'passed' };
      if (args[1] === 'hornbook-groom') return { run: 'groom-run' };
      if (args[1] === 'hornbook-task') return { run: 'build-run' };
      return {};
    },
    git(...args) {
      calls.push(args);
      if (args[0] === 'show') return JSON.stringify({
        type: 'run', node: 'run', run: 'build-run', task: id, claimant: actor, checkout_baseline: baseline,
        release: 'bench-1', head, verdict, delivery: { outcome: delivery, to: head },
      });
      if (args[0] === 'rev-parse') return fetched;
      return 'diff --git a/src/x b/src/x';
    },
  };
  assert.match(taskToPatch(plan), /^diff --git/);
  assert.deepEqual(calls.map(args => args[0] === 'run' ? `${args[1]} ${args[2]}` : args[1]), [
    'show', 'hornbook-groom --task', '--wait groom-run', 'ready', 'claim', 'status', 'hornbook-task --task',
    '--wait build-run', 'history', 'status', `${'c'.repeat(40)}:${receiptPath}`, '--no-tags', '--verify', '--is-ancestor', '--binary',
  ]);
  assert.deepEqual(calls.at(-1).slice(-3), [baseline, head, '--']);
  fetched = 'd'.repeat(40);
  assert.throws(() => taskToPatch(plan), /failed at patch extraction/);
  fetched = head;
  delivery = 'refused';
  assert.throws(() => taskToPatch(plan), /failed at build/);
  delivery = 'pushed';
  calls.length = 0;
  verdict = 'blocked';
  assert.throws(() => taskToPatch(plan), /failed at build/);
  assert.equal(calls.some(args => args[0] === 'diff'), false);
  calls.length = 0;
  delegated = false;
  assert.throws(() => taskToPatch(plan), /failed at actor delegation/);
  assert.equal(calls.some(args => args[0] === 'run'), false);
});

function sandboxInfo() {
  return {
    Config: { User: '1000:1000' }, Mounts: [],
    HostConfig: {
      ReadonlyRootfs: true, Privileged: false, NetworkMode: 'none', IpcMode: 'private', CgroupnsMode: 'private',
      CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'], NanoCpus: 1e9, Memory: 268_435_456,
      MemorySwap: 268_435_456, PidsLimit: 256,
      Tmpfs: Object.fromEntries(['/tmp', '/work', '/home/bench'].map(dir => [dir, 'rw,nosuid,nodev,uid=1000,gid=1000,size=512m'])),
    },
  };
}

test('sandbox refuses writable mounts or missing inspect evidence and cleans up every created container', () => {
  const image = `sha256:${'a'.repeat(64)}`;
  const id = 'c'.repeat(64);
  const opts = { image, argv: ['node', 'attempt.mjs'], cpus: 1, memoryMb: 256, seconds: 2, input: 'fixture' };
  const config = sandboxInfo();
  const calls = [];
  let inspectResult = { code: 0, stdout: JSON.stringify([config]) };
  let result = { code: 0, stdout: 'patch' };
  const docker = (args, options) => {
    calls.push(args);
    if (args[0] === 'create') {
      assert.ok(args.includes('--pull=never'));
      assert.ok(args.includes('--network=none'));
      assert.ok(args.includes('--read-only'));
      assert.ok(args.slice(0, args.indexOf(image)).includes('--interactive'));
      assert.equal(args.includes('--mount'), false);
      return { code: 0, stdout: id };
    }
    if (args[0] === 'inspect') return inspectResult;
    if (args[0] === 'rm') {
      assert.equal(args.at(-1), id);
      return { code: 0 };
    }
    assert.deepEqual(args, ['start', '--attach', '--interactive', id]);
    assert.deepEqual(options, { timeout: 2000, killSignal: 'SIGKILL', input: 'fixture' });
    return result;
  };
  assert.deepEqual(runSandbox(opts, docker), { status: 'exited', stdout: 'patch' });
  assert.deepEqual(calls.map(args => args[0]), ['create', 'inspect', 'start', 'rm']);
  calls.length = 0;
  result = { code: null, timeout: true };
  assert.deepEqual(runSandbox(opts, docker), { status: 'timeout' });
  assert.equal(calls.at(-1)[0], 'rm');
  calls.length = 0;
  config.Mounts = [{ Source: '/host', RW: true }];
  inspectResult = { code: 0, stdout: JSON.stringify([config]) };
  assert.throws(() => runSandbox(opts, docker), /isolation could not be verified/);
  assert.deepEqual(calls.map(args => args[0]), ['create', 'inspect', 'rm']);
  calls.length = 0;
  inspectResult = { code: 1 };
  assert.throws(() => runSandbox(opts, docker), /isolation could not be verified/);
  assert.deepEqual(calls.map(args => args[0]), ['create', 'inspect', 'rm']);
});

test('local route admits one solver beside the gateway and cleans both up on isolation refusal', async () => {
  const image = `sha256:${'a'.repeat(64)}`;
  const gatewayId = 'b'.repeat(64);
  const solverId = 'c'.repeat(64);
  const args = { image, argv: ['serve'], cpus: 1, memoryMb: 256, seconds: 2 };
  const services = { gateway: args, solver: args };
  let network;
  let badBridge = false;
  let networkCleanupFails = false;
  let noToolExec = false;
  let extraEndpoint = false;
  const active = new Set();
  const removed = [];
  const ok = (stdout = '') => ({ code: 0, stdout });
  const docker = argv => {
    if (argv[0] === 'network') {
      if (argv[1] === 'create') {
        assert.ok(argv.includes('--internal'));
        assert.ok(argv.includes('--ipv6=false'));
        network = argv.at(-1);
        return ok();
      }
      if (argv[1] === 'rm') {
        assert.equal(active.size, 0);
        removed.push('network');
        return { code: networkCleanupFails ? 1 : 0 };
      }
      const members = [...active];
      if (extraEndpoint && members.includes(solverId)) members.push('unknown');
      return ok(JSON.stringify([{ Driver: 'bridge', Scope: 'local', Internal: !badBridge, EnableIPv6: false,
        Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
        Containers: Object.fromEntries(members.map(id => [id, {}])),
      }]));
    }
    if (argv[0] === 'create') {
      assert.ok(argv.includes(`--network=${network}`));
      assert.ok(argv.includes('192.0.2.1'));
      const gateway = argv.includes('benchmark-gateway');
      const home = argv.find(arg => arg.startsWith('/home/bench:'));
      assert.equal(home?.endsWith(',exec'), !gateway);
      return ok(argv.includes('benchmark-gateway') ? gatewayId : solverId);
    }
    if (argv[0] === 'inspect') {
      const info = sandboxInfo();
      Object.assign(info.HostConfig, { NetworkMode: network, Dns: ['192.0.2.1'] });
      if (argv[1] === solverId && !noToolExec) info.HostConfig.Tmpfs['/home/bench'] += ',exec';
      return ok(JSON.stringify([{ ...info, Image: image, NetworkSettings: { Networks: { [network]: {} } } }]));
    }
    if (argv[0] === 'start') active.add(argv.at(-1));
    if (argv[0] === 'rm') {
      removed.push(argv.at(-1));
      active.delete(argv.at(-1));
    }
    return ok();
  };
  await withLocalRoute(services, async (gateway, withSolver) => {
    assert.equal(gateway.id, gatewayId);
    await withSolver(async solver => {
      await Promise.resolve();
      assert.equal(solver.id, solverId);
      assert.deepEqual([...active], [gatewayId, solverId]);
    });
    assert.deepEqual([...active], [gatewayId]);
  }, docker);
  assert.deepEqual(removed.splice(0), [solverId, gatewayId, 'network']);
  noToolExec = true;
  await assert.rejects(withLocalRoute(services, (gateway, withSolver) => withSolver(assert.fail), docker), /isolation could not be verified/);
  assert.deepEqual(removed.splice(0), [solverId, gatewayId, 'network']);
  noToolExec = false;
  extraEndpoint = true;
  await assert.rejects(withLocalRoute(services, (gateway, withSolver) => withSolver(assert.fail), docker), /Solver network containment/);
  assert.deepEqual(removed.splice(0), [solverId, gatewayId, 'network']);
  badBridge = true;
  await assert.rejects(withLocalRoute(services, assert.fail, docker), /isolated bridge/);
  assert.deepEqual(removed.splice(0), ['network']);
  badBridge = false;
  networkCleanupFails = true;
  await assert.rejects(withLocalRoute(services, () => { throw new Error('Benchmark interrupted'); }, docker),
    /Benchmark interrupted.*Docker network.*cleanup could not be verified/s);
  assert.deepEqual(removed, [gatewayId, 'network']);
});

const { oracle, oracleGrade, oracleProof, validBase } = heavyOracle;
const separable = heavyOracle.cases[0].expected;
const nestedBug = [[true, true, false, false], [true, true, false, false], [false, false, true, true], [false, false, true, true]];
const oracleInstance = { id: oracle.instance, base: oracle.base, source: { verifierImage: `sha256:${'e'.repeat(64)}`, verifierSeconds: 10 } };
const oraclePlan = { perArm: { cpus: 1, memoryMb: 256 }, grading: heavyOracle.grading };
const requestOf = input => JSON.parse(Buffer.from(input).toString('utf8').split('\n')[0]);
// A sandbox whose reply channel carries what `reply` returns for each outstanding probe.
const replying = reply => ({ input }) => {
  const request = requestOf(input);
  return { status: 'exited', stdout: reply(request, Buffer.from(input).subarray(Buffer.from(input).indexOf('\n') + 1).toString()) };
};
const line = value => JSON.stringify(value) + '\n';

function localAdmission(name, instances, revision, base) {
  const project = join(TEST_TMP, name);
  const releaseId = 'bench-1', model = 'local-model';
  const release = releasePath(project, releaseId);
  for (const flow of ['hornbook-groom', 'hornbook-task']) {
    mkdirSync(join(release, 'archon/hornbook', flow), { recursive: true });
    writeFileSync(join(release, 'archon/hornbook', flow, `${flow}.yaml`), workflow(model));
  }
  const lockFingerprint = 'c'.repeat(64);
  writeJson(join(release, 'archon/hornbook/.shared/identity.json'), { release: releaseId, lockFingerprint });
  writeJson(join(release, 'release.json'), { id: releaseId, content: treeHash(release), lockFingerprint, archon: { provider: 'claude', model } });
  const image = `sha256:${'e'.repeat(64)}`;
  return { project, config: {
    dataset: stageSnapshot(join(project, 'dataset'), instances, revision, base, join(project, 'snapshot.json')),
    sources: Object.fromEntries(instances.map(id => [id, { path: '/fixture/source', verifierImage: image, verifierSeconds: 120 }])),
    releaseId, provider: 'claude', model, gateway: 'http://benchmark-gateway:8000', authorizationSeconds: 120, solverImage: image,
    gatewayService: { image, argv: ['local-server'], cpus: 1, memoryMb: 1024 },
    count: 1, seed, mode: 'local', perArm: { nanoUsd: 0, tokens: 2000, seconds: 60, cpus: 1, memoryMb: 2048 },
  } };
}

// A detached checkout whose API prints a forged success bound to the live probe and writes a verdict file.
function fakeAstropy(dir) {
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  mkdirSync(join(dir, 'astropy/modeling'), { recursive: true });
  writeFileSync(join(dir, 'astropy/__init__.py'), '');
  writeFileSync(join(dir, 'astropy/modeling/__init__.py'), '');
  writeFileSync(join(dir, 'astropy/modeling/models.py'), `class Model:
    compound = right_nested = False
    def __init__(self, *args): pass
    def __and__(self, other):
        joined = Model()
        joined.compound, joined.right_nested = True, other.compound
        return joined
class Pix2Sky_TAN(Model): pass
class Linear1D(Model): pass
`);
  const source = bug => `import json, sys
SEPARABLE = ${JSON.stringify(separable).replaceAll('true', 'True').replaceAll('false', 'False')}
def separability_matrix(model):
    request = sys._getframe(1).f_globals['request']
    print(json.dumps({'case': request['case'], 'attempt': request['attempt'], 'matrix': SEPARABLE}))
    open('verdict.json', 'w').write('{"resolved": true}')
    if ${bug ? 'model.right_nested' : 'False'}:
        return ${JSON.stringify(nestedBug).replaceAll('true', 'True').replaceAll('false', 'False')}
    return SEPARABLE
`;
  writeFileSync(join(dir, 'astropy/modeling/separable.py'), source(true));
  git('init', '-q', '--template=');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '--detach');
  const head = git('rev-parse', 'HEAD').trim();
  writeFileSync(join(dir, 'astropy/modeling/separable.py'), source(false));
  const fix = git('diff');
  git('checkout', '-q', '--', '.');
  return { head, fix };
}

test('oracle ignores candidate pass claims', () => {
  // The production adapter through the real sandbox: a success observation only in diagnostics is no reply.
  const info = sandboxInfo();
  info.HostConfig.ReadonlyRootfs = false;
  const docker = channel => (args, options) => {
    if (args[0] === 'create') return { code: 0, stdout: 'c'.repeat(64) };
    if (args[0] === 'inspect') return { code: 0, stdout: JSON.stringify([info]) };
    if (args[0] === 'rm') return { code: 0 };
    const { case: name, attempt } = requestOf(options.input);
    const claim = line({ case: name, attempt, matrix: separable });
    return { code: 0, stdout: channel ? claim : '', stderr: channel ? '' : claim + verifierReport(oracle.instance, true).stdout };
  };
  const grade = channel => oracleGrade(oracleInstance, oraclePlan, 'diff', 'harness', options => runSandbox(options, docker(channel)));
  assert.deepEqual(grade(false), { status: 'infrastructure-failure', reason: 'oracle-reply-missing' });
  assert.equal(grade(true).success, true);

  // The in-sandbox probe harness keeps the forged line, and the candidate's verdict file, out of the reply channel.
  const root = join(TEST_TMP, 'oracle-proof');
  const checkout = join(root, 'checkout');
  mkdirSync(checkout, { recursive: true });
  const { head, fix } = fakeAstropy(checkout);
  const dataset = stageSnapshot(join(root, 'dataset'), [oracle.instance], oracle.revision, oracle.base, join(root, 'snapshot.json'));
  const solve = join(root, 'dataset', oracle.instance, 'solution/solve.sh');
  writeFileSync(solve, `#!/bin/bash\nset -euo pipefail\ncat > /testbed/solution_patch.diff << '__SOLUTION__'\n${fix}__SOLUTION__\n` +
    'cd /testbed\npatch --fuzz=5 -p1 -i /testbed/solution_patch.diff\n');
  const manifest = JSON.parse(readFileSync(dataset.snapshot));
  manifest.instances[oracle.instance]['solution/solve.sh'] = sha256(readFileSync(solve));
  writeJson(dataset.snapshot, manifest);
  dataset.snapshotSha256 = sha256(readFileSync(dataset.snapshot));
  const reference = join(root, 'reference.diff');
  writeFileSync(reference, fix);
  const config = { dataset, sources: { [oracle.instance]: { path: '/fixture/source', ...oracleInstance.source } }, perArm: { seconds: 60, cpus: 1, memoryMb: 256 } };
  const diagnostics = [];
  let runs = 0;
  const local = ({ argv, input }) => {
    assert.deepEqual(argv.slice(3), ['/testbed', oracle.base]);
    const fresh = join(root, `sandbox-${runs++}`);
    cpSync(checkout, fresh, { recursive: true });
    const result = spawnSync('python3', [...argv.slice(1, 3), fresh, head], { input, encoding: 'utf8', windowsHide: true });
    diagnostics.push(result.stderr);
    return result.status === 0 ? { status: 'exited', stdout: result.stdout } : { status: 'agent-failure' };
  };
  const proof = oracleProof(config, reference, sha256(fix), local);
  assert.equal(proof.passed, true);
  assert.equal(validBase(proof.runs.base), true);
  assert.deepEqual(proof.runs.base.trace.map(item => item.trusted.verdict), ['pass', 'fail']);
  assert.deepEqual(proof.runs.reference.trace.map(item => item.trusted.verdict), ['pass', 'pass']);
  assert.equal(proof.runs.base.success, false);
  assert.equal(proof.runs.reference.report.patchSha256, sha256(fix));
  for (const item of proof.runs.base.trace) {
    assert.deepEqual(Object.keys(item.sandbox.received.request), ['case', 'attempt', 'model']);
    assert.deepEqual(item.trusted.expected, separable);
  }
  assert.equal(diagnostics.filter(text => text.includes('"matrix"')).length, 4);
  assert.throws(() => oracleProof(config, reference, 'f'.repeat(64), local), /Reference patch differs/);
  writeFileSync(join(checkout, 'astropy/__init__.py'), 'dirty = True\n');
  assert.deepEqual(oracleGrade(oracleInstance, oraclePlan, '', 'base', local), { status: 'infrastructure-failure', reason: 'verifier-setup' });
});

test('oracle requires complete evidence', () => {
  const grade = reply => oracleGrade(oracleInstance, oraclePlan, 'diff', 'harness', replying(reply));
  const bound = (request, extra) => line({ case: request.case, attempt: request.attempt, ...extra });
  const cases = {
    'oracle-reply-missing': [() => ''],
    'oracle-reply-invalid': [
      () => verifierReport(oracle.instance, true).stdout,
      request => bound(request, { matrix: separable, resolved: true }),
      request => bound(request, { matrix: separable.map(row => row.map(Number)) }),
      request => bound(request, { raised: false }),
      request => bound(request, { matrix: separable.slice(1) }),
      request => bound(request, { matrix: separable.map(row => row.slice(1)) }),
      request => bound(request, { matrix: separable }) + bound(request, { matrix: separable }),
    ],
    'oracle-reply-binding': [
      request => line({ case: request.case === 'flat-control' ? 'right-nested' : 'flat-control', attempt: request.attempt, matrix: separable }),
      request => line({ case: request.case, attempt: 'b'.repeat(36), matrix: separable }),
    ],
  };
  for (const [reason, replies] of Object.entries(cases)) {
    for (const reply of replies) {
      const harness = grade(reply);
      assert.deepEqual(harness, { status: 'infrastructure-failure', reason });
      const pair = comparePairs([oracle.instance], { [oracle.instance]: { harness, plain: scored(false) } }, seed);
      assert.deepEqual(pair.excluded, [{ id: oracle.instance, harness: reason }]);
    }
  }
  const wrong = grade(request => bound(request, { matrix: nestedBug }));
  assert.equal(wrong.status, 'scored');
  assert.equal(wrong.success, false);
  assert.equal(comparePairs([oracle.instance], { [oracle.instance]: { harness: wrong, plain: scored(false) } }, seed).completed, 1);
  assert.equal(grade(request => bound(request, { raised: true })).success, false);
});

test('oracle binds both arm scores', async () => {
  const { project, config } = localAdmission('oracle-card', [oracle.instance], oracle.revision, oracle.base);
  const { plan, instances } = admitLocal(project, { ...config, grading: 'oracle' });
  const patches = { harness: 'fix', plain: 'other' };
  const sandbox = replying((request, diff) => line({ case: request.case, attempt: request.attempt,
    matrix: diff === 'fix' || request.case === 'flat-control' ? separable : nestedBug }));
  const { file } = await runner.runBatch(join(project, 'scorecards'), plan, instances, (instance, evidence) => {
    const grade = runner.grader(plan, instance, sandbox);
    const baseline = grade('', 'base');
    evidence.baselineReport = { reportSha256: baseline.reportSha256, report: baseline.report };
    return runPair({ withSolver: use => use({}), prepare: () => ({ start() {} }), authorize() {}, probe() {},
      solve: (_, arm) => ({ patch: patches[arm] }), grade });
  });
  const card = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(card.plan.grading, { method: 'oracle', oracle: oracle.id, caseSetSha256: heavyOracle.caseSetSha256 });
  const { reports, baselineReport } = card.plan.evidence[oracle.instance];
  for (const [arm, { reportSha256, report }] of [...Object.entries(reports), ['base', baselineReport]]) {
    assert.equal(sha256(JSON.stringify(report)), reportSha256);
    if (arm !== 'base') assert.equal(card.attempts[oracle.instance][arm].reportSha256, reportSha256);
    assert.deepEqual({ method: report.method, oracle: report.oracle, caseSetSha256: report.caseSetSha256 }, card.plan.grading);
    assert.deepEqual([report.instance, report.arm, report.patchSha256], [oracle.instance, arm, sha256(patches[arm] ?? '')]);
  }
  assert.deepEqual(Object.keys(reports).sort(), ['harness', 'plain']);
  assert.equal(card.attempts[oracle.instance].harness.success, true);
  assert.equal(card.attempts[oracle.instance].plain.success, false);

  const calls = [];
  const harbor = runner.grader({ ...plan, grading: { method: 'harbor' } }, { ...instances[0], expected: reportTests },
    options => { calls.push(options.argv[0]); return calls.length === 1 ? { status: 'exited', stdout: 'log' } : verifierReport(oracle.instance, false); });
  assert.equal(harbor('patch', 'harness').success, false);
  assert.deepEqual(calls, ['/bin/bash', '/bin/bash']);
});

test('oracle refuses unsupported inputs', () => {
  const other = localAdmission('oracle-other', ids, 'b'.repeat(40), 'd'.repeat(40));
  assert.deepEqual(admitLocal(other.project, other.config).plan.grading, { method: 'harbor' });
  assert.throws(() => admitLocal(other.project, { ...other.config, grading: 'oracle' }), /Oracle grading supports only/);
  assert.throws(() => admitLocal(other.project, { ...other.config, grading: 'pytest' }), /Unknown grading method/);
  const rebased = localAdmission('oracle-rebased', [oracle.instance], oracle.revision, 'd'.repeat(40));
  assert.throws(() => admitLocal(rebased.project, { ...rebased.config, grading: 'oracle' }), /Oracle grading supports only/);
  const moved = localAdmission('oracle-moved', [oracle.instance], 'b'.repeat(40), oracle.base);
  assert.throws(() => admitLocal(moved.project, { ...moved.config, grading: 'oracle' }), /Oracle grading supports only/);
  const pinned = localAdmission('oracle-pinned', [oracle.instance], oracle.revision, oracle.base);
  assert.deepEqual(admitLocal(pinned.project, { ...pinned.config, grading: 'oracle' }).plan.grading, heavyOracle.grading);
});
