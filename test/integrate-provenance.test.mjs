// Real release surfaces and the production integration launch, with an isolated Archon home and local origin.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { setup, git, makeReady, task, advance } from './backlog-helpers.mjs';
import { buildRelease } from '../src/build.mjs';
import { install } from '../src/project.mjs';
import { runWorkflow } from '../src/run-start.mjs';
import { readJson, storeDir, writeJson } from '../src/util.mjs';
import { engineHome } from '../src/archon-home.mjs';
import { pinnedEngine, preparedProviderReceipt, requirePrepared, thawWorkflowSources } from './archon-fixtures.mjs';

const root = path.resolve(import.meta.dirname, '..');
const local = (name) => path.join(root, 'components', name);
const pin = pinnedEngine();
const platform = `${process.platform}-${process.arch}`;
const binary = path.join(storeDir({ HB_HOME: process.env.HB_TEST_REAL_HOME }), 'tools/archon', pin.version, pin.assets[platform].name);
const home = path.join(TEST_TMP, 'tools');
const tool = path.join(home, '.dev-harness/tools/archon', pin.version, pin.assets[platform].name);
fs.mkdirSync(path.dirname(tool), { recursive: true });
fs.copyFileSync(binary, tool);
fs.chmodSync(tool, 0o755);
process.env.HB_HOME = home;
const archon = engineHome(pin.version);
test.after(() => thawWorkflowSources(archon));
const receipt = path.join(archon, 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
fs.mkdirSync(path.dirname(receipt), { recursive: true });
// Bash-only nodes need matching-tag provider metadata for workflow loading but never execute a provider.
fs.copyFileSync(requirePrepared(preparedProviderReceipt(pin.version), `the Archon ${pin.version} Claude provider receipt`), receipt);


async function fixture() {
  const p = setup(1);
  const project = p.project;
  const manifest = {
    name: 'fixture', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low' },
    integration: { allow: [{ target: 'main', actors: ['claude:coord'] }] },
    checks: { test: 'node --version' },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: local('backlog') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: local('workflows') }, include: ['.shared', 'hornbook-integrate'] },
      archon: { kind: 'tool', source: pin.source, assets: { [platform]: pin.assets[platform].name }, bin: { [platform]: pin.assets[platform].name } },
    },
  };
  writeJson(path.join(project, 'harness.json'), manifest);
  writeJson(path.join(project, 'harness.lock.json'), { lockVersion: 1, components: { archon: pin } });
  const old = await buildRelease(project);
  install(project, old.dir);
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'old release');
  git(project, 'push', '-q', 'origin', 'main');
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(project, 'DH-1', 'VERIFY');
  const reviewed = git(project, 'rev-parse', 'origin/hb/task/DH-1');
  git(project, 'checkout', '-q', 'main');
  manifest.version = '1.0.1';
  writeJson(path.join(project, 'harness.json'), manifest);
  const current = await buildRelease(project);
  install(project, current.dir);
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'current release');
  git(project, 'push', '-q', 'origin', 'main');
  return { ...p, reviewed, target: git(project, 'rev-parse', 'HEAD'), old: old.id, current: current.id };
}

test('the real gate rejects broken targets and production launch integrates an older task', async () => {
  const p = await fixture();
  checkBrokenTargets(p);
  let result;
  try { result = await runWorkflow(p.project, 'hornbook-integrate', '', { task: 'DH-1', actor: 'claude:coord', signals: { on() {}, off() {} }, pollMs: 600000 }); }
  catch (e) { throw new Error(`${e.message}\n${fs.readFileSync(path.join(p.project, '.harness', `last-run-${process.pid}.log`), 'utf8')}`); }
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  const candidate = git(p.remote, 'rev-parse', 'refs/heads/main');
  assert.equal(git(p.project, 'rev-list', '--parents', '-n', '1', candidate), `${candidate} ${p.target} ${p.reviewed}`);
  assert.notEqual(p.old, p.current);
  assert.equal(JSON.parse(git(p.project, 'show', `${p.reviewed}:.harness/ledger.json`)).release, p.old);
  assert.equal(JSON.parse(git(p.project, 'show', `${p.target}:.harness/ledger.json`)).release, p.current);
  const art = result.artifacts;
  assert.ok(art, JSON.stringify(result));
  const provenance = readJson(path.join(art, 'provenance.json'));
  assert.equal(provenance.release, p.current);
  assert.equal(provenance.baseline, p.target);
});

// Each broken target is committed before the gate, as it would be in a freshly cut run worktree.
function checkBrokenTargets(p) {
  const yaml = fs.readFileSync(path.join(p.project, '.archon/workflows/hornbook/hornbook-integrate/hornbook-integrate.yaml'), 'utf8');
  const [, release, digest] = yaml.match(/gate\.mjs verify (\S+) (\S+)/);
  const original = git(p.remote, 'rev-parse', 'refs/heads/main');
  for (const kind of ['missing', 'stale', 'altered']) {
    const wt = path.join(p.root, `broken-${kind}`);
    git(p.project, 'worktree', 'add', '-q', '--detach', wt, p.target);
    const ledger = path.join(wt, '.harness/ledger.json');
    if (kind === 'missing') fs.rmSync(ledger);
    if (kind === 'stale') { const data = readJson(ledger); data.release = p.old; writeJson(ledger, data); }
    if (kind === 'altered') fs.appendFileSync(path.join(wt, '.archon/workflows/hornbook/.shared/checks.json'), ' ');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-qm', `broken ${kind}`);
    const broken = git(wt, 'rev-parse', 'HEAD');
    const gate = spawnSync(process.execPath, [path.join(wt, '.archon/workflows/hornbook/.shared/gate.mjs'), 'verify', release, digest], { cwd: wt, encoding: 'utf8', windowsHide: true });
    assert.equal(gate.status, 1, kind + gate.stdout + gate.stderr);
    assert.match(gate.stderr, /GATE FAILED/);
    assert.equal(git(wt, 'rev-parse', 'HEAD'), broken);
    assert.equal(git(p.remote, 'rev-parse', 'refs/heads/main'), original);
    assert.equal(git(p.project, 'for-each-ref', '--format=%(refname)', 'refs/hb/integrate'), '');
    git(p.project, 'worktree', 'remove', '--force', wt);
  }
}

test('a broken target stops the production integration before merge and host checks', async () => {
  const p = await fixture();
  fs.rmSync(path.join(p.project, '.harness/ledger.json'));
  git(p.project, 'add', '-A');
  git(p.project, 'commit', '-qm', 'missing activation');
  git(p.project, 'push', '-q', 'origin', 'main');
  const broken = git(p.project, 'rev-parse', 'HEAD');
  const ledger = git(p.remote, 'rev-parse', 'refs/heads/hb/backlog');
  await assert.rejects(runWorkflow(p.project, 'hornbook-integrate', '', { task: 'DH-1', actor: 'claude:coord', signals: { on() {}, off() {} }, pollMs: 600000 }), (error) => {
    assert.equal(error.code, 'run-failed');
    assert.match(error.message, /gate provenance is failed; gate candidate is skipped; gate final-gate is skipped/);
    return true;
  });
  const dir = path.join(p.project, '.harness/integration');
  const journal = readJson(path.join(dir, fs.readdirSync(dir).find((name) => name.endsWith('.json'))));
  assert.equal(journal.refusal.code, 'run-failed');
  assert.equal(journal.candidate, null);
  assert.deepEqual(journal.hostChecks, []);
  assert.equal(journal.receipt, null);
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog'), ledger);
  const worktree = git(p.project, 'worktree', 'list', '--porcelain').split('\n').find((line) => line.startsWith('worktree ') && line.includes('worktrees'));
  assert.ok(worktree);
  assert.equal(git(worktree.slice('worktree '.length), 'rev-parse', 'HEAD'), broken);
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/main'), broken);
  assert.equal(git(p.project, 'for-each-ref', '--format=%(refname)', 'refs/hb/integrate'), '');
});
