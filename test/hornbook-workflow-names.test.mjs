import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease, builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { resolveModels } from '../src/models.mjs';
import { OLD_WORKFLOW_LAYOUT, WORKFLOW_LAYOUT, WORKFLOW_RENAMES, statePath, workflowMigration } from '../src/names.mjs';
import { install, readLedger, releasePath, rollback, surfaceDrift } from '../src/project.mjs';
import { pump } from '../src/pump.mjs';
import { componentContent } from '../src/resolve.mjs';
import { releaseGate } from '../src/session.mjs';
import { formatUpgrade, upgrade } from '../src/upgrade.mjs';
import { readJson, walk, writeFile, writeJson } from '../src/util.mjs';
import { git, makeProject, makeReady, setup, task, tmp } from './backlog-helpers.mjs';
import { gateWorkflow, legacyWorkflow, PLATFORM, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const older = Object.keys(WORKFLOW_RENAMES);
const current = Object.values(WORKFLOW_RENAMES);
// The shipped built-ins: the renamed ones and those that never had a pre-cutover name (DH-1360, DH-1458, DH-1677, DH-1974).
const shipped = [...current, 'hornbook-conflict', 'hornbook-judge', 'hornbook-maintain', 'hornbook-retro'];
const [oldAdjudicate, oldGroom, , , , oldTask] = older;
const gates = { [oldTask]: ['provenance', 'final-gate'], [oldGroom]: ['done', 'previous-final'] };

const cli = (project, args, env = process.env) => spawnSync(process.execPath, [HB, ...args], { cwd: project, env, encoding: 'utf8', windowsHide: true });
const saveMain = (project, label) => {
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', label);
  git(project, 'push', '-q', 'origin', 'main');
};
const builtInPaths = (layout, names) => names.map((name) => `${layout.installed}/${name}/${name}.yaml`).sort();

function fixtureRelease(project, id, layout, workflowGates, { tools = {}, withBacklog = false } = {}) {
  const dir = path.join(tmp(), id);
  fs.mkdirSync(dir, { recursive: true });
  if (withBacklog) fs.cpSync(statePath(project, 'bin'), path.join(dir, 'bin'), { recursive: true });
  const texts = workflowGates[oldTask] ? { [oldTask]: legacyWorkflow(workflowGates[oldTask], oldTask) } : {};
  const facts = writeWorkflows(dir, workflowGates, texts, layout);
  writeFile(path.join(dir, layout.release, '.shared/stamp'), id);
  const lockFingerprint = writeLock(dir, tools);
  const release = { id, agents: [], skills: {}, plugins: [], tools, lockFingerprint, ...facts, builder: builderIdentity(), content: releaseContent(dir), archon: {} };
  writeJson(path.join(dir, 'release.json'), release);
  install(project, dir);
  return release;
}

function notices(output, manifest = 'hornbook.json') {
  for (const line of workflowMigration(manifest)) assert.ok(output.includes(line), line + '\n' + output);
  assert.match(output, /hb upgrade --bump patch/);
}

test('upgrade, staged upgrade and rollback switch the owned pack and explain the cutover', async () => {
  const { project } = makeProject();
  const legacy = fixtureRelease(project, 'rename-1.0.0', OLD_WORKFLOW_LAYOUT, Object.fromEntries(older.map((name) => [name, ['done']])));
  const oldFiles = builtInPaths(OLD_WORKFLOW_LAYOUT, older);
  const newFiles = builtInPaths(WORKFLOW_LAYOUT, current);
  assert.deepEqual(Object.keys(readLedger(project).files).filter((f) => f.endsWith('.yaml')).sort(), oldFiles);
  assert.deepEqual(walk(path.join(releasePath(project, legacy.id), OLD_WORKFLOW_LAYOUT.release)).filter((f) => f.endsWith('.yaml')).sort(),
    older.map((n) => `${n}/${n}.yaml`).sort());
  writeFile(path.join(project, '.archon/workflows/custom/keep.yaml'), 'custom workflow\n');

  const before = releaseGate({ project, active: { release: legacy.id, builder: { version: '1.0.0' } }, me: { version: '1.0.0' }, cmd: 'run' });
  assert.doesNotMatch(before.lines.join('\n'), /Workflow rename/);
  const behind = releaseGate({ project, active: { release: legacy.id, builder: { version: '1.0.0' } }, me: { version: '2.0.0' }, cmd: 'run' });
  assert.equal(behind.refuse, undefined);
  notices(behind.lines.join('\n'));

  saveMain(project, 'legacy activation');
  const currentBuilder = { version: '2.0.0', fingerprint: 'a'.repeat(64) };
  const branchGate = (target) => releaseGate({
    project, active: { release: legacy.id, builder: { version: '1.0.0' } },
    me: currentBuilder, cmd: 'run', env: { HB_INTEGRATION_BRANCH: target },
  });

  git(project, 'switch', '-c', 'rollback-target');
  const restored = fixtureRelease(project, 'rename-0.9.0', OLD_WORKFLOW_LAYOUT, { [oldTask]: ['done'] });
  writeJson(statePath(project, 'active.json'), { release: restored.id, activatedBy: currentBuilder });
  writeFile(path.join(project, WORKFLOW_LAYOUT.installed, 'project-owned.txt'), 'retained after rollback\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-m', 'rollback on integration');
  git(project, 'switch', 'main');
  const rolledBack = branchGate('rollback-target');
  assert.equal(rolledBack.state, 'branch');
  assert.match(rolledBack.lines.join('\n'), /git merge rollback-target/);
  assert.doesNotMatch(rolledBack.lines.join('\n'), /Workflow rename/);

  git(project, 'switch', '-c', 'cutover');
  const updated = fixtureRelease(project, 'rename-2.0.0', WORKFLOW_LAYOUT, { 'hornbook-adjudicate': ['done'] });
  writeJson(statePath(project, 'active.json'), { release: updated.id, builder: currentBuilder });
  git(project, 'add', '-A');
  git(project, 'commit', '-m', 'cutover on integration');
  git(project, 'switch', 'main');
  const branch = branchGate('cutover');
  assert.equal(branch.state, 'branch');
  assert.match(branch.lines.join('\n'), /git merge cutover/);
  for (const line of workflowMigration('hornbook.json').slice(0, -1)) assert.ok(branch.lines.includes(line));

  const skills = path.join(project, 'fixture-skills');
  writeFile(path.join(skills, 'ponytail/SKILL.md'), 'Keep the change small.\n');
  const manifest = {
    name: 'rename', version: '1.0.0', agents: ['codex'], checks: { test: 'true' },
    archon: { provider: 'codex', model: 'test', effort: 'high', workflowSkills: ['hb-engineering', 'hb-testing', 'ponytail', 'hb-project-shape'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(ROOT, 'components/workflows') } },
      deliverySkills: { kind: 'skills', source: { type: 'local', path: path.join(ROOT, 'components/delivery/skills') }, include: ['hb-engineering', 'hb-testing', 'hb-project-shape'] },
      ponytail: { kind: 'skills', source: { type: 'local', path: skills } },
    },
  };
  const manifestPath = path.join(project, 'hornbook.json');
  const validation = { validate: () => ({ ok: true, results: [] }), bump: 'patch' };
  const paths = [[oldAdjudicate, 'hornbook-adjudicate'], [`${oldAdjudicate}/${oldAdjudicate}.yaml`, 'hornbook-adjudicate/hornbook-adjudicate.yaml']];
  for (const [entry, replacement] of paths) {
    writeJson(manifestPath, { ...manifest, components: { ...manifest.components, workflows: { ...manifest.components.workflows, include: ['.shared', entry] } } });
    await assert.rejects(upgrade(project, validation), (error) => {
      assert.ok(error.message.includes(`components.workflows.include: replace ${entry} with ${replacement}`), error.message);
      notices(error.message, 'the project manifest');
      return true;
    });
  }
  writeJson(manifestPath, manifest);
  const legacyDir = releasePath(project, legacy.id);
  const parked = path.join(tmp(), 'retained-payload');
  fs.renameSync(legacyDir, parked);
  let staged;
  try {
    staged = await upgrade(project, { ...validation, activateNow: false });
  } finally {
    fs.renameSync(parked, legacyDir);
  }
  assert.equal(staged.activated, false);
  notices(formatUpgrade(staged));
  assert.deepEqual(JSON.parse(JSON.stringify(staged)).workflowMigrations, workflowMigration('hornbook.json'));
  assert.ok(oldFiles.every((f) => fs.existsSync(path.join(project, f))));
  assert.ok(newFiles.every((f) => !fs.existsSync(path.join(project, f))));

  const activated = await upgrade(project, validation);
  assert.equal(activated.activated, true);
  notices(formatUpgrade(activated));
  assert.deepEqual(activated.workflowMigrations, staged.workflowMigrations);
  assert.deepEqual(Object.keys(readLedger(project).files).filter((f) => f.endsWith('.yaml')).sort(), builtInPaths(WORKFLOW_LAYOUT, shipped));
  assert.deepEqual(walk(path.join(releasePath(project, activated.release), WORKFLOW_LAYOUT.release)).filter((f) => f.endsWith('.yaml')).sort(),
    shipped.map((n) => `${n}/${n}.yaml`).sort());
  assert.ok(oldFiles.every((f) => !fs.existsSync(path.join(project, f))));
  assert.equal(fs.existsSync(path.join(project, OLD_WORKFLOW_LAYOUT.installed, '.shared/stamp')), false);
  assert.equal(fs.readFileSync(path.join(project, '.archon/workflows/custom/keep.yaml'), 'utf8'), 'custom workflow\n');

  for (const flags of [[], ['--preflight']]) {
    const obsolete = cli(project, ['run', ...flags, oldTask]);
    assert.equal(obsolete.status, 1);
    assert.match(obsolete.stderr, /Run hb run hornbook-task with the same arguments/);
    notices(obsolete.stderr);
  }
  const unknown = cli(project, ['run', '--preflight', 'harness-custom']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no workflow harness-custom/);
  assert.doesNotMatch(unknown.stderr, /Workflow rename/);

  const unowned = path.join(project, WORKFLOW_LAYOUT.installed, 'project-owned.txt');
  writeFile(unowned, 'keep this file\n');
  fs.mkdirSync(path.join(legacyDir, WORKFLOW_LAYOUT.release, '.shared/empty'), { recursive: true });
  rollback(project, { to: legacy.id });
  await assert.rejects(pump(project, 'ci:smoke', { env: {}, lock: () => assert.fail('rollback pump must stop before acquiring a lock') }),
    /hb pump requires the current workflow layout before it can claim tasks/);
  assert.equal(fs.readFileSync(unowned, 'utf8'), 'keep this file\n');
  assert.ok(surfaceDrift(project).every((item) => !item.rel.startsWith(WORKFLOW_LAYOUT.installed)));
  assert.deepEqual(Object.keys(readLedger(project).files).filter((f) => f.endsWith('.yaml')).sort(), oldFiles);
  assert.ok(oldFiles.every((f) => fs.existsSync(path.join(project, f))));
  assert.ok(newFiles.every((f) => !fs.existsSync(path.join(project, f))));
});

test('workflow selection ignores an unrelated directory and refuses a pre-cutover workflow source at build', async () => {
  const project = tmp();
  const source = { type: 'local', path: path.join(project, 'workflow-source') };
  writeFile(path.join(source.path, '.shared/readme.md'), 'shared');
  writeFile(path.join(source.path, 'hornbook-task/README.md'), 'not a workflow');
  const component = { kind: 'workflows', source, include: ['.shared', oldTask] };
  assert.deepEqual(componentContent('workflows', { ...component, source: { ...source, baseDir: project } }).files, ['.shared/readme.md']);
  writeFile(path.join(source.path, oldTask, `${oldTask}.yaml`), gateWorkflow(['done'], { name: oldTask }));
  writeJson(path.join(project, 'hornbook.json'), {
    name: 'old-source', version: '1.0.0', agents: ['codex'], checks: { test: 'true' },
    archon: { provider: 'codex', model: 'test', effort: 'high' },
    components: { workflows: component, policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } } },
  });
  await assert.rejects(buildRelease(project), (error) => {
    assert.ok(error.message.includes(`components.workflows: ${oldTask}/${oldTask}.yaml uses the old workflow layout`), error.message);
    assert.match(error.message, /source or base revision/);
    notices(error.message);
    return true;
  });
});

test('qualified stale model keys name the exact replacement and leave other missing-workflow errors intact', () => {
  const workflows = { 'hornbook-task': gateWorkflow(['done'], { name: 'hornbook-task' }) };
  const mapping = (key) => ({ label: 'workflow-models.yaml', entries: [{ key: `${key}.implement`, workflow: key, provider: 'codex', line: 4 }] });
  assert.throws(() => resolveModels(mapping(oldTask), workflows, {}, ['codex']), (error) => {
    assert.match(error.message, /replace this model key with hornbook-task\.implement and keep its value/);
    notices(error.message, 'the project manifest');
    return true;
  });
  assert.throws(() => resolveModels(mapping('harness-custom'), workflows, {}, ['codex']), {
    message: 'workflow-models.yaml:4: harness-custom.implement: no workflow harness-custom in this release',
  });
});

test('runs report groups only the renamed built-ins and preserves run records', () => {
  const project = tmp();
  const day = '2026-11-23';
  const rows = [oldTask, 'hornbook-task', 'harness-custom'].map((workflow, i) => {
    const run = `run-${i}`;
    const artifacts = path.join(project, 'artifacts', run);
    writeJson(path.join(artifacts, 'run-record.json'), { run, workflow, startedAt: `${day}T12:00:00Z` });
    return { run, workflow, verdict: 'passed', artifacts };
  });
  const journal = statePath(project, 'runs.jsonl');
  const bytes = rows.map((row) => JSON.stringify(row)).join('\n');
  writeFile(journal, bytes);
  const report = cli(project, ['runs', 'report', '--json', '--end', day]);
  assert.equal(report.status, 0, report.stderr);
  assert.deepEqual(JSON.parse(report.stdout).rows.map(({ workflow, runs }) => [workflow, runs]), [['harness-custom', 1], ['hornbook-task', 2]]);
  assert.equal(fs.readFileSync(journal, 'utf8'), bytes);
  assert.equal(readJson(path.join(rows[0].artifacts, 'run-record.json')).workflow, oldTask);
});

test('old task and groom verdicts use their own gates after activation and deliver to the local origin', () => {
  const { project, root } = setup(1);
  const home = path.join(root, 'home');
  const tools = { archon: { version: '0.14.0', bin: { [PLATFORM]: path.basename(process.execPath) } } };
  const legacy = fixtureRelease(project, 'retained-1.0.0', OLD_WORKFLOW_LAYOUT, gates, { tools, withBacklog: true });
  saveMain(project, 'old layout');
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const baseline = git(project, 'rev-parse', 'origin/hb/task/DH-1');
  const wt = path.join(root, 'old-run');
  const branch = `hb/${oldTask}-42`;
  git(project, 'worktree', 'add', '-q', '-b', branch, wt, baseline);
  writeFile(path.join(wt, 'src/dh-1/owned.txt'), 'change\n');
  git(wt, 'add', 'src');
  git(wt, 'commit', '-qm', 'run change');
  const head = git(wt, 'rev-parse', 'HEAD');
  const tree = git(wt, 'rev-parse', 'HEAD^{tree}');
  const worker = 'codex:w1';
  const fixture = path.join(root, 'archon-fixtures.json');
  const details = {};
  const msg = 'Backlog task DH-1 (version x): Task';
  const review = 'review-r1';
  const node = (nodeId, additions = {}) => ({ nodeId, state: 'completed', ...additions });
  function evidence(i, workflow, nodes, user_message = '') {
    const run = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const artifacts = path.join(root, 'archon/artifacts/runs', run);
    writeJson(path.join(artifacts, 'provenance.json'), {
      run, workflow, task: user_message, baseline, branch, release: legacy.id, lockFingerprint: legacy.lockFingerprint, builder: legacy.builder,
    });
    details[run] = { id: run, workflow_name: workflow, status: 'completed', user_message,
      checkout_baseline: { commit: baseline }, working_path: wt, nodes,
      transcript_path: path.join(root, 'archon/logs', `${run}.jsonl`),
    };
    return { run, artifacts };
  }
  const build = evidence(1, oldTask, [...gates[oldTask].map((g) => node(g)), node(review, { outputPreview: '{"verdict":"approve"}',
    execution: { attempt: { id: 'one' }, binding: { sessionOrigin: 'fresh' } } })], msg);
  writeJson(path.join(build.artifacts, 'reviews/1.json'), { n: 1, tree, head, verdict: 'approve', findings: [] });
  details[build.run].events = ['started', 'completed'].map((state) => ({ workflow_run_id: build.run, event_type: `node_${state}`,
    step_name: review, data: { attempt: { id: 'one' }, node_output: '{"verdict":"approve"}' } }));
  const groom = evidence(2, oldGroom, gates[oldGroom].map((g) => node(g)));
  const missing = evidence(3, oldGroom, [node('done')]);
  writeJson(fixture, details);
  fs.appendFileSync(statePath(project, 'runs.jsonl'), JSON.stringify({ run: build.run, workflow: oldTask, deliveryLaunch: { task: 'DH-1', branch } }) + '\n');

  const archon = path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  placeStandIn(archon);
  importHost(ROOT, legacy.builder, { HB_HOME: home });
  const shim = path.join(root, 'archon.cjs');
  writeFile(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
    const args = process.argv.slice(1);
    const data = JSON.parse(require('fs').readFileSync(${JSON.stringify(fixture)}, 'utf8'));
    console.log(JSON.stringify(args[0] === 'project' ? { projects: [] } : args[1] === 'runs' ? { runs: [], total: 0 } : data[args[2]]));
    process.exit(0);
  }\n`);
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', HB_HEAVY_CHECKS: '0', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const check = ({ run }, verdict) => {
    const result = cli(project, ['run', '--check', run, '--reverify', '--as', worker, '--json'], env);
    assert.equal(result.status, verdict === 'passed' ? 0 : 1, result.stdout + result.stderr);
    const out = JSON.parse(result.stdout);
    assert.equal(out.verdict, verdict, result.stdout + result.stderr);
    return out;
  };
  const before = check(build, 'passed');
  assert.equal(readJson(path.join(build.artifacts, 'run-record.json')).workflow, oldTask);
  assert.equal(before.recorded.delivery.outcome, 'pushed');
  assert.equal(git(project, 'ls-remote', 'origin', 'refs/heads/hb/task/DH-1').split(/\s/)[0], head);
  check(groom, 'passed');
  assert.equal(readJson(path.join(groom.artifacts, 'run-record.json')).workflow, oldGroom);
  assert.ok(check(missing, 'blocked').problems.includes('gate previous-final is absent'));

  fixtureRelease(project, 'retained-1.0.1', WORKFLOW_LAYOUT, {
    'hornbook-task': ['new-only'], 'hornbook-groom': ['replacement-final'],
  }, { tools, withBacklog: true });
  const after = check(build, 'passed');
  assert.deepEqual(after.gates, before.gates);
  assert.equal(after.recorded.delivery.outcome, 'unchanged');
  assert.equal(check(groom, 'passed').gates['previous-final'], 'completed');
  assert.ok(check(missing, 'blocked').problems.includes('gate previous-final is absent'));
  assert.equal(readJson(path.join(build.artifacts, 'provenance.json')).workflow, oldTask);
});

test('a completed 0.17.1 groom is recorded after the rollback to the 0.14.0 routing release', () => {
  const { project, root } = setup(1);
  const home = path.join(root, 'home');
  // A dedicated Archon base keeps the 0.17.1 engine home out of the person's own home.
  const archonHome = path.join(root, 'archon-home');
  fs.mkdirSync(path.join(archonHome, 'hornbook-engines/0.17.1'), { recursive: true });
  const toolsFor = (version) => ({ archon: { version, bin: { [PLATFORM]: path.basename(process.execPath) } } });
  for (const version of ['0.14.0', '0.17.1']) {
    const file = path.join(home, `.dev-harness/tools/archon/${version}`, path.basename(process.execPath));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    placeStandIn(file);
  }
  fixtureRelease(project, 'routing-0.14.0', OLD_WORKFLOW_LAYOUT, gates, { tools: toolsFor('0.14.0'), withBacklog: true });
  saveMain(project, 'routing release');
  // The candidate release the groom started on, committed before the run so its baseline records it.
  const candidate = fixtureRelease(project, 'candidate-0.17.1', OLD_WORKFLOW_LAYOUT, gates, { tools: toolsFor('0.17.1'), withBacklog: true });
  saveMain(project, 'candidate release');
  const baseline = git(project, 'rev-parse', 'HEAD');
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  const taskBaseline = git(project, 'rev-parse', 'origin/hb/task/DH-1');
  const wt = path.join(root, 'old-run');
  git(project, 'worktree', 'add', '-q', '-b', 'hb/hornbook-groom-77', wt, taskBaseline);
  writeFile(path.join(wt, 'src/dh-1/owned.txt'), 'change\n');
  git(wt, 'add', 'src');
  git(wt, 'commit', '-qm', 'run change');
  const run = '22222222-3333-4444-8555-666666666666';
  const artifacts = path.join(root, 'archon/artifacts/runs', run);
  writeJson(path.join(artifacts, 'provenance.json'), { run, workflow: oldGroom, baseline, branch: 'main', release: candidate.id, lockFingerprint: candidate.lockFingerprint, builder: candidate.builder });
  const detail = { id: run, workflow_name: oldGroom, status: 'completed', user_message: '',
    checkout_baseline: { commit: baseline }, working_path: wt, nodes: gates[oldGroom].map((nodeId) => ({ nodeId, state: 'completed' })),
    transcript_path: path.join(root, 'archon/logs', `${run}.jsonl`) };
  const fixture = path.join(root, 'archon-fixtures.json');
  writeJson(fixture, { [run]: detail });
  // Only the run's own 0.17.1 home answers; the rolled-back 0.14.0 home has no such record.
  const marker = path.join(root, 'read-from-0.17.1-home');
  const shim = path.join(root, 'archon.cjs');
  writeFile(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
    const fs = require('fs');
    const data = JSON.parse(fs.readFileSync(${JSON.stringify(fixture)}, 'utf8'));
    const own = String(process.env.ARCHON_HOME || '').endsWith('hornbook-engines/0.17.1');
    const args = process.argv.slice(1);
    if (own && args[1] === 'get' && args[2] === ${JSON.stringify(run)}) fs.writeFileSync(${JSON.stringify(marker)}, process.env.ARCHON_HOME);
    if (args[1] === 'runs') return process.stdout.write(JSON.stringify(own ? { runs: Object.values(data), total: 1 } : { runs: [], total: 0 })), process.exit(0);
    process.stdout.write(JSON.stringify(own ? data[args[2]] ?? data[run] : {}));
    process.exit(0);
  }\n`);
  importHost(ROOT, candidate.builder, { HB_HOME: home });
  // The coordinator commits the rollback activation; both the committed HEAD and the active release pin 0.14.0.
  fixtureRelease(project, 'routing-0.14.0-rollback', OLD_WORKFLOW_LAYOUT, gates, { tools: toolsFor('0.14.0'), withBacklog: true });
  saveMain(project, 'rollback activation');
  assert.equal(JSON.parse(fs.readFileSync(path.join(project, '.harness/active.json'), 'utf8')).release, 'routing-0.14.0-rollback');
  const env = { ...process.env, HB_HOME: home, ARCHON_HOME: archonHome, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const other = spawnSync(path.join(home, '.dev-harness/tools/archon/0.17.1', path.basename(process.execPath)), ['workflow', 'runs'], {
    env: { ...env, ARCHON_HOME: path.join(root, 'other/hornbook-engines/0.17.1').replaceAll('\\', '/') }, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(other.status, 0, other.stderr);
  assert.deepEqual(JSON.parse(other.stdout), { runs: [], total: 0 });
  const result = cli(project, ['run', '--check', run, '--as', 'codex:w1', '--json'], env);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.verdict, 'passed', result.stdout + result.stderr);
  assert.equal(out.gates['previous-final'], 'completed');
  assert.equal(readJson(path.join(artifacts, 'run-record.json')).workflow, oldGroom);
  assert.equal(readJson(path.join(artifacts, 'provenance.json')).release, candidate.id);
  assert.ok(fs.existsSync(marker), 'the record was read from the run\'s own 0.17.1 home');
  assert.equal(fs.readFileSync(marker, 'utf8'), path.join(archonHome, 'hornbook-engines/0.17.1'));
});

test('active source and documentation use the current workflow names and managed paths', () => {
  const namesCopies = ['src/names.mjs', 'components/backlog/lib/names.mjs', 'components/workflows/.shared/names.mjs'];
  const copies = namesCopies.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'));
  assert.ok(copies.every((copy) => copy === copies[0]));
  const history = /^(docs\/(costs|evidence|optimisation-review|decision-record)\.md|docs\/(designs|incidents|investigations|upstream)\/)/;
  const explicit = new Set([...namesCopies, 'src/groom-proof-command.mjs', 'docs/guide/updating.md']);
  const stale = new RegExp(`(?:${older.join('|')}|(?:workflows|archon)/${OLD_WORKFLOW_LAYOUT.pack}(?:/|[\`'"]|$))`, 'm');
  const files = ['README.md', ...['src', 'bin', 'scripts', 'components', 'model-sets', 'profiles', '.github', 'fixtures/shop-api', 'docs'].flatMap((dir) =>
    walk(path.join(ROOT, dir)).map((f) => `${dir}/${f}`))];
  const failures = files.filter((f) => !explicit.has(f) && !history.test(f) &&
    (stale.test(f) || stale.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))));
  assert.deepEqual(failures, []);
});
