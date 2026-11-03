import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { install, rollback, uninstall, verify } from '../src/project.mjs';
import { hashFile, walk, writeFile, writeJson } from '../src/util.mjs';
import { task } from './backlog-helpers.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

function builder(extra = {}, version = '1.0.0') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-bb-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version, agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } },
      ...extra,
    },
  });
  return dir;
}

function gitProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-bp-'));
  git(root, 'init', '-q', '--bare', '-b', 'main', path.join(root, 'remote.git'));
  git(root, 'clone', '-q', path.join(root, 'remote.git'), 'p');
  const p = path.join(root, 'p');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  writeFile(path.join(p, 'AGENTS.md'), 'user agents\n');
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'user');
  git(p, 'push', '-q', 'origin', 'main');
  return p;
}

const snapshot = (dir) => Object.fromEntries(walk(dir, new Set(['.git'])).map((f) => [f, hashFile(path.join(dir, f))]));

test('the backlog component installs as owned .harness/bin and rules, and records its script hash', async () => {
  const rulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-rules-'));
  writeFile(path.join(rulesDir, 'label.mjs'), "export default { id: 'needs-label', check: () => [] };\n");
  const b = builder({ 'my-rules': { kind: 'backlog-rules', source: { type: 'local', path: rulesDir } } });
  const built = await buildRelease(b, { outDir: path.join(b, 'out') });
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  assert.match(release.backlog.scriptHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(release.backlog.rules, ['my-rules']);
  const p = gitProject();
  install(p, built.dir);
  assert.ok(fs.existsSync(path.join(p, '.harness/bin/task.mjs')));
  assert.ok(fs.existsSync(path.join(p, '.harness/rules/my-rules/label.mjs')));
  const active = JSON.parse(fs.readFileSync(path.join(p, '.harness/active.json'), 'utf8'));
  assert.equal(active.history.at(-1).scriptHash, release.backlog.scriptHash);
  fs.appendFileSync(path.join(p, '.harness/bin/task.mjs'), '\n// edited\n');
  assert.ok(verify(p).some((x) => x === 'modified: .harness/bin/task.mjs'));
  const res = uninstall(p);
  assert.ok(res.kept.includes('.harness/bin/task.mjs'));
  assert.ok(fs.existsSync(path.join(p, '.harness/bin/task.mjs')), 'an edited owned file is kept');
  assert.ok(!fs.existsSync(path.join(p, '.harness/ledger.json')));
});

test('builds refuse duplicate grooming rule ids and a second component writing the same workflow', async () => {
  const rulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-rules-'));
  writeFile(path.join(rulesDir, 'stale.mjs'), "export default { id: 'stale', check: () => [] };\n");
  await assert.rejects(buildRelease(builder({ r: { kind: 'backlog-rules', source: { type: 'local', path: rulesDir } } }), { outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'o-')) }), /grooming rule stale/);
  const wf = { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'harness-selftest'] };
  await assert.rejects(buildRelease(builder({ workflows: wf, again: wf }), { outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'o-')) }), /already provided by another workflows component/);
});

test('install, a new release, rollback and uninstall leave the backlog checkout and ledger untouched', async () => {
  const b = builder();
  const v1 = await buildRelease(b, { outDir: path.join(b, 'out') });
  const p = gitProject();
  install(p, v1.dir);
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'harness');
  git(p, 'push', '-q', 'origin', 'main');
  task(p, ['init', '--prefix', 'T'], { as: 'claude:coord' });
  task(p, ['new', 'Keep me'], { as: 'claude:coord' });
  const tipBefore = git(p, 'rev-parse', 'origin/hb/backlog');
  const before = snapshot(path.join(p, 'backlog'));
  writeJson(path.join(b, 'harness.json'), { ...JSON.parse(fs.readFileSync(path.join(b, 'harness.json'), 'utf8')), version: '1.1.0' });
  const v2 = await buildRelease(b, { outDir: path.join(b, 'out') });
  install(p, v2.dir);
  rollback(p);
  uninstall(p);
  assert.deepEqual(snapshot(path.join(p, 'backlog')), before);
  assert.equal(git(p, 'ls-remote', 'origin', 'refs/heads/hb/backlog').split(/\s/)[0], tipBefore);
  assert.equal(fs.readFileSync(path.join(p, 'AGENTS.md'), 'utf8'), 'user agents\n');
});
