// DH-1097: hb diff, hb upgrade and hb apply print a release plan that lists the security-relevant changes first.
// The plan informs and stops nothing.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject, printApply } from '../src/apply.mjs';
import { localRemotePath } from '../src/edit.mjs';
import { manifestPath, statePath } from '../src/names.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { formatUpgrade, upgrade } from '../src/upgrade.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HB = path.join(root, 'bin/hb.mjs');
process.env.HB_HOME = path.join(TEST_TMP, 'home');

// A release folder as the builder writes one, with only the files the plan reads; `change` edits the defaults.
const store = path.join(TEST_TMP, 'releases');
const flow = (steps) => `name: hornbook-task\nnodes:\n${steps.map(([id, prompt]) => `  - id: ${id}\n    prompt: ${prompt}\n`).join('')}`;
function release(id, change = (r) => r) {
  const r = change({
    release: { id, archon: { provider: 'claude', model: 'opus', effort: 'high' }, components: { guard: { enabled: true } } },
    lock: {
      ext: { source: { type: 'git' }, version: '1.0.0', commit: 'aaa' },
      core: { source: { type: 'local' }, version: 'local-aaa', treeSha256: 'aaa' },
      guard: { source: { type: 'local' }, version: 'local-bbb', treeSha256: 'bbb' },
    },
    policy: 'Keep secrets out of logs.\nNever push with force.\n',
    hooks: { 'claude/hb-core/hooks/guard.mjs': 'refuse()\n' },
    checks: { test: 'npm test', lint: 'npm run lint' },
    limits: { runUsd: 30, runTokens: 400, stepUsd: 10, dayUsd: 1000, dayTokens: 4000 },
    workflows: { 'hornbook-task.yaml': flow([['implement', 'build it']]) },
  });
  const dir = path.join(store, id);
  const files = {
    'release.json': JSON.stringify(r.release), 'harness.lock.json': JSON.stringify({ components: r.lock }), 'policy.md': r.policy, ...r.hooks,
    'archon/hornbook/.shared/checks.json': JSON.stringify(r.checks), 'archon/hornbook/.shared/limits.json': JSON.stringify(r.limits),
    ...Object.fromEntries(Object.entries(r.workflows).map(([f, text]) => [`archon/hornbook/${f}`, text])),
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}
const hbDiff = (a, b, ...more) => {
  const result = spawnSync(process.execPath, [HB, 'diff', a, b, ...more, '--project', TEST_TMP], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const base = release('base');

test('AC 1: one change of each of the seven kinds is listed, and hb diff prints them before the guidance history', () => {
  const risky = release('risky', (r) => {
    r.lock.ext = { ...r.lock.ext, version: '1.1.0', commit: 'bbb' };
    r.hooks['claude/hb-core/hooks/guard.mjs'] = 'allow()\n';
    r.policy = 'Keep secrets out of logs.\n';
    delete r.checks.lint;
    r.limits.runUsd = 60;
    r.workflows['hornbook-task.yaml'] = flow([['implement', 'build it'], ['deploy', 'ship it']]);
    r.release.archon.providers = ['claude', 'codex'];
    return r;
  });
  assert.deepEqual(JSON.parse(hbDiff(base, risky, '--json')).security, [
    { kind: 'component', item: 'ext' },
    { kind: 'hook', item: 'claude/hb-core/hooks/guard.mjs' },
    { kind: 'policy', item: 'Never push with force.' },
    { kind: 'check', item: 'lint' },
    { kind: 'limit', item: 'runUsd' },
    { kind: 'workflow', item: 'hornbook-task.yaml step deploy' },
    { kind: 'provider', item: 'codex' },
  ]);
  const text = hbDiff(base, risky);
  assert.ok(text.startsWith('Security-relevant changes:\n  component: ext\n'), text);
  assert.ok(text.indexOf('  provider: codex') < text.indexOf('Guidance history:'), text);
});

test('AC 2: a local version, a changed step, an added policy line, a model and effort change and a lowered limit are no security change', () => {
  const quiet = release('quiet', (r) => {
    r.lock.core = { ...r.lock.core, version: 'local-ccc', treeSha256: 'ccc' };
    r.workflows['hornbook-task.yaml'] = flow([['implement', 'build it with tests']]);
    r.policy += 'Write tests first.\n';
    r.release.archon = { ...r.release.archon, model: 'sonnet', effort: 'low' };
    r.limits.runUsd = 20;
    return r;
  });
  assert.match(hbDiff(base, quiet), /^Security-relevant changes: none$/m);
});

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const pass = { validate: () => ({ ok: true, results: [] }) };
let n = 0;

// A committed project on its own local bare origin, whose release records its check map (the workflows component writes it).
function project(checks) {
  const dir = path.join(TEST_TMP, `project-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  writeJson(manifestPath(dir), {
    name: 'plan', version: '1.0.0', agents: ['claude'], checks,
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['x'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(root, 'test/fixtures/models/workflows') } },
    },
  });
  const bare = localRemotePath(dir);
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  git(TEST_TMP, 'init', '-q', '--bare', '-b', 'main', bare);
  git(dir, 'remote', 'add', 'origin', bare);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'fixture');
  return dir;
}
const edit = (dir, change) => { const m = readJson(manifestPath(dir)); change(m); writeJson(manifestPath(dir), m); };
const security = (text) => text.slice(text.indexOf('Security-relevant changes:')).split('\n').slice(1).filter((line) => line.startsWith('  ') && !line.startsWith('   '));

test('AC 3: an upgrade with --no-activate prints the plan, a dropped check first, before the active release line', async () => {
  const dir = project({ test: 'true', lint: 'true' });
  const first = await upgrade(dir, { ...pass });
  edit(dir, (m) => { delete m.checks.lint; });
  const staged = await upgrade(dir, { ...pass, activateNow: false });
  assert.equal(staged.activated, false);
  const text = formatUpgrade(staged);
  assert.match(text, new RegExp(`^Release plan: ${first.release} -> ${staged.release}$`, 'm'));
  assert.ok(security(text).includes('  check: lint'), text);
  assert.ok(text.indexOf('Release plan:') < text.indexOf('active release:'), text);
});

test('AC 4: apply prints that no release was active, then a raised limit before the activation line', async () => {
  const dir = project({ test: 'true' });
  const printed = async () => {
    const lines = [];
    const log = console.log;
    console.log = (line) => lines.push(String(line));
    try { printApply(await applyProject(dir, { actor: 'claude:apply', installTools: async () => ({}), doctor: () => ({ manual: [] }) })); }
    finally { console.log = log; }
    return lines.join('\n');
  };
  assert.match(await printed(), /^Release plan: no active release to compare$/m);
  edit(dir, (m) => { m.version = '1.0.1'; m.limits = { runUsd: 60 }; });
  const text = await printed();
  assert.ok(security(text).includes('  limit: runUsd'), text);
  assert.ok(text.indexOf('  limit: runUsd') < text.indexOf('Activated plan-1.0.1.'), text);
});

test('AC 5: a plan that cannot be computed is one line, and the upgrade still activates', async () => {
  const dir = project({ test: 'true' });
  await upgrade(dir, { ...pass });
  edit(dir, (m) => { m.limits = { dayUsd: 500 }; });
  const next = await upgrade(dir, { ...pass, plan: () => { throw new Error('plan exploded'); } });
  assert.equal(next.activated, true);
  assert.equal(readJson(statePath(dir, 'active.json')).release, next.release);
  const lines = formatUpgrade(next).split('\n');
  assert.deepEqual(lines.filter((line) => line.startsWith('Release plan')), ['Release plan unavailable: plan exploded']);
});
