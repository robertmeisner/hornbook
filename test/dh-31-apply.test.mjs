import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { doctor } from '../src/doctor.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { toolPath } from '../src/tools.mjs';

const root = path.resolve(import.meta.dirname, '..');
const project = path.join(TEST_TMP, 'shop');
const remote = path.join(TEST_TMP, 'remote.git');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const fakeDoctor = () => ({ manual: ['manual step'] });
const platform = `${process.platform}-${process.arch}`;
const source = { type: 'github-release', repo: 'test/rtk', constraint: '1.0.0' };
const rtk = { version: '1.0.0', bin: { [platform]: 'rtk' } };
const skill = '---\nname: sample\ndescription: test\n---\ncontent\n';
const fakeTools = async (p, { onProvider }) => {
  assert.match(readJson(path.join(p, '.harness/local.json')).skipped.join(), /RTK tool not installed|^$/);
  const bin = toolPath('rtk', rtk);
  writeFile(bin, 'fake tool');
  onProvider('codex');
  onProvider('claude');
  return { rtk: bin };
};

function fixture() {
  fs.mkdirSync(project, { recursive: true });
  git(TEST_TMP, 'init', '--bare', '-q', remote);
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'Test');
  git(project, 'config', 'user.email', 'test@example.com');
  git(project, 'remote', 'add', 'origin', remote);
  writeJson(path.join(project, 'harness.json'), {
    name: 'shop-api', version: '1.0.0', agents: ['claude', 'codex'], checks: { test: 'true' },
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['x'] },
    components: {
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(root, 'test/fixtures/models/workflows') } },
      skills: { kind: 'skills', source: { type: 'local', path: 'skills' } },
      rtk: { kind: 'tool', source, assets: { [platform]: 'rtk' }, bin: rtk.bin },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } },
    },
  });
  writeFile(path.join(project, 'workflow-models.yaml'), 'default: claude/opus low\nreview: codex/m low\n');
  writeFile(path.join(project, 'skills/sample/SKILL.md'), skill);
  writeJson(path.join(project, 'harness.lock.json'), { components: { rtk: { kind: 'tool', source, version: '1.0.0', tag: 'v1.0.0', commit: 'a'.repeat(40), assets: { [platform]: { name: 'rtk', sha256: 'x' } } } } });
  writeFile(path.join(TEST_TMP, 'home/.agents/skills/sample/SKILL.md'), skill);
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
  assert.deepEqual(readJson(path.join(project, '.harness/providers.json')).registered, ['codex', 'claude']);
  assert.equal(fs.readFileSync(path.join(project, '.agents/skills/sample/SKILL.md'), 'utf8'), skill);
  assert.deepEqual(readJson(path.join(project, '.harness/ledger.json')).reused, {});
  const hook = readJson(path.join(project, '.harness/local.json')).entries.find((e) => e.kind === 'codex-hook');
  assert.ok(hook);
  assert.match(hook.command, /rtk.*hook codex/);
  assert.match(JSON.stringify(readJson(path.join(project, '.codex/hooks.json'))), /hook codex/);
  assert.deepEqual(first.providers, ['codex', 'claude']);
  assert.match(first.restartWarning, /3090/);
  const repeated = await applyProject(project, options);
  assert.equal(repeated.restartWarning, null);
  assert.match(git(project, 'show', 'origin/hb/backlog:config.yml'), /task_prefix: SA/);
  assert.ok(fs.existsSync(path.join(project, 'backlog/config.yml')));
  const local = fs.readFileSync(path.join(project, '.harness/local.json'), 'utf8');
  const history = fs.readFileSync(path.join(project, '.harness/active.json'), 'utf8');
  writeJson(path.join(project, '.harness/ui.json'), { pid: 2147483647, port: 3091 });
  const second = await applyProject(project, options);
  assert.equal(fs.existsSync(path.join(project, '.harness/ui.json')), false);
  assert.equal(second.noop, true);
  assert.equal(second.restartWarning, null);
  assert.equal(fs.readFileSync(path.join(project, '.harness/local.json'), 'utf8'), local);
  const manual = doctor(project, { external: { spend: () => ({}), projects: () => [] } }).manual;
  assert.match(manual[0], /Claude.*trust/);
  assert.match(manual[1], /Codex.*hooks/);
  assert.match(manual[2], /codex/);
  assert.match(manual.at(-1), /Commit/);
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

test('apply refuses a bare repository even when it has an origin and checks', async () => {
  const dir = path.join(TEST_TMP, 'bare.git');
  git(TEST_TMP, 'init', '--bare', '-q', dir);
  git(dir, 'remote', 'add', 'origin', remote);
  writeJson(path.join(dir, 'harness.json'), { name: 'bare', version: '1.0.0', agents: [], archon: { provider: 'codex', model: 'm', effort: 'low' }, components: {}, checks: { test: 'true' } });
  let installed = false;
  await assert.rejects(applyProject(dir, { installTools: async () => { installed = true; } }), /git init.*hb init --local-remote/);
  assert.equal(installed, false);
  assert.equal(fs.existsSync(path.join(dir, '.harness')), false);
});


test('apply adopts an existing ledger and honors explicit home skill reuse', async () => {
  const dir = path.join(TEST_TMP, 'adopter');
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'remote', 'add', 'origin', remote);
  const manifest = readJson(path.join(project, 'harness.json'));
  manifest.name = 'another-name';
  manifest.components.skills.source.path = path.join(project, 'skills');
  manifest.components.skills.reuse = 'user-if-identical';
  writeJson(path.join(dir, 'harness.json'), manifest);
  fs.copyFileSync(path.join(project, 'workflow-models.yaml'), path.join(dir, 'workflow-models.yaml'));
  writeJson(path.join(dir, 'harness.lock.json'), readJson(path.join(project, 'harness.lock.json')));
  git(dir, 'add', 'harness.json'); git(dir, 'commit', '-qm', 'initial');
  await applyProject(dir, { installTools: fakeTools, doctor: fakeDoctor, actor: 'human:test' });
  assert.match(git(dir, 'show', 'origin/hb/backlog:config.yml'), /task_prefix: SA/);
  assert.match(fs.readFileSync(path.join(dir, 'backlog/config.yml'), 'utf8'), /task_prefix: SA/);
  assert.equal(fs.existsSync(path.join(dir, '.agents/skills/sample/SKILL.md')), false);
  assert.ok(readJson(path.join(dir, '.harness/ledger.json')).reused['codex:sample']);
});
