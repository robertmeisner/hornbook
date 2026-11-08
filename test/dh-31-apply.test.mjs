import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { doctor } from '../src/doctor.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const project = path.join(TEST_TMP, 'shop');
const remote = path.join(TEST_TMP, 'remote.git');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
const fakeDoctor = () => ({ manual: ['manual step'] });
const fakeTools = async (_p, { onProvider }) => { onProvider('codex'); return {}; };

function fixture() {
  fs.mkdirSync(project, { recursive: true });
  git(TEST_TMP, 'init', '--bare', '-q', remote);
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'Test');
  git(project, 'config', 'user.email', 'test@example.com');
  git(project, 'remote', 'add', 'origin', remote);
  writeJson(path.join(project, 'harness.json'), {
    name: 'shop-api', version: '1.0.0', agents: ['codex'], checks: { test: 'true' },
    archon: { provider: 'codex', model: 'm', effort: 'low' },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } },
    },
  });
  git(project, 'add', 'harness.json'); git(project, 'commit', '-qm', 'initial');
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
}

test('apply creates and repairs setup, refuses edits, and remembers provider progress', async () => {
  fixture();
  writeJson(path.join(project, '.harness/ui.json'), { pid: process.pid, port: 3090 });
  const options = { installTools: fakeTools, doctor: fakeDoctor, actor: 'human:test' };
  await assert.rejects(applyProject(project, { ...options, installTools: async (_p, { onProvider }) => {
    onProvider('codex'); throw new Error('later provider failed');
  } }), /later provider failed/);
  assert.deepEqual(readJson(path.join(project, '.harness/providers.json')).registered, ['codex']);
  const first = await applyProject(project, options);
  assert.deepEqual(first.providers, ['codex']);
  assert.match(first.restartWarning, /3090/);
  assert.match(git(project, 'show', 'origin/hb/backlog:config.yml'), /task_prefix: SA/);
  assert.ok(fs.existsSync(path.join(project, 'backlog/config.yml')));
  const local = fs.readFileSync(path.join(project, '.harness/local.json'), 'utf8');
  const history = fs.readFileSync(path.join(project, '.harness/active.json'), 'utf8');
  const second = await applyProject(project, options);
  assert.equal(second.noop, true);
  assert.equal(second.restartWarning, null);
  assert.equal(fs.readFileSync(path.join(project, '.harness/local.json'), 'utf8'), local);
  const manual = doctor(project, { external: { spend: () => ({}), projects: () => [] } }).manual;
  assert.match(manual[0], /Codex.*hooks/);
  assert.match(manual[1], /codex/);
  assert.match(manual[2], /Commit/);
  assert.equal(fs.readFileSync(path.join(project, '.harness/active.json'), 'utf8'), history);
  const ledger = readJson(path.join(project, '.harness/ledger.json'));
  const owned = Object.keys(ledger.files)[0];
  assert.ok(owned);
  const file = path.join(project, owned);
  fs.rmSync(file);
  await applyProject(project, options);
  assert.ok(fs.existsSync(file));
  writeFile(file, 'edited');
  const before = fs.readFileSync(path.join(project, '.harness/active.json'), 'utf8');
  await assert.rejects(applyProject(project, options), /modified:/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'edited');
  assert.equal(fs.readFileSync(path.join(project, '.harness/active.json'), 'utf8'), before);
});

test('apply refuses missing repository, origin and checks before installation', async () => {
  const dir = path.join(TEST_TMP, 'refusals'); fs.mkdirSync(dir);
  writeJson(path.join(dir, 'harness.json'), { name: 'empty', version: '1.0.0', agents: [], archon: { provider: 'codex', model: 'm', effort: 'low' }, components: {}, checks: {} });
  await assert.rejects(applyProject(dir), /git init.*hb init --local-remote/);
  git(dir, 'init', '-q');
  await assert.rejects(applyProject(dir), /git remote add origin/);
  git(dir, 'remote', 'add', 'origin', remote);
  await assert.rejects(applyProject(dir), /set checks in harness.json/);
  assert.equal(fs.existsSync(path.join(dir, '.harness')), false);
});
