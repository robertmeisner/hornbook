import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { buildRelease, checkGateRules, lockProject, recoverRelease } from '../src/build.mjs';
import { doctor, skillWarnings } from '../src/doctor.mjs';
import { initProject, setComponent } from '../src/edit.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { activate, install, readActive, readRelease, rollback, syncLocal, uninstall, verify } from '../src/project.mjs';
import { latestStable, resolveComponent } from '../src/resolve.mjs';
import { setupOf } from '../src/integrate.mjs';
import { forgetWhole } from '../src/release-whole.mjs';
import { hashFile, readJson, storeDir, walk, writeFile, writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';
import { recordScript, setup } from './backlog-helpers.mjs';
import { writeRelease } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
let tmp;
let n = 0;

const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });

function upstream(dir) {
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 't@t');
  sh(dir, 'config', 'user.name', 't');
  writeFile(path.join(dir, 'LICENSE'), 'MIT License\n');
  const commit = (body, tag) => {
    writeFile(path.join(dir, 'skills/up-skill/SKILL.md'), `---\nname: up-skill\ndescription: x\n---\n${body}\n`);
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-qm', body);
    sh(dir, 'tag', tag);
  };
  commit('one', 'v1.0.0');
  commit('two', 'v1.1.0');
  commit('three', 'v2.0.0-rc.1');
  return dir;
}

// base names the builder checkout a local component points into: this repository's, or a copy of it that builds the project.
function builderProject(extra = {}, base = repoRoot) {
  const dir = path.join(tmp, `builder-${++n}`);
  const at = (c) => path.join(base, 'components', c);
  fs.mkdirSync(dir, { recursive: true });
  writeFile(path.join(dir, 'mine/my-skill/SKILL.md'), '---\nname: my-skill\ndescription: x\n---\nmine\n');
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail'] },
    checks: { ok: 'node -e 0' },
    components: {
      up: { kind: 'skills', source: { type: 'git', url: path.join(tmp, 'up'), path: 'skills', constraint: '1' } },
      mine: { kind: 'skills', source: { type: 'local', path: 'mine' } },
      core: { kind: 'plugin', source: { type: 'local', path: at('core') } },
      'read-guard': { kind: 'plugin', source: { type: 'local', path: at('hb-read-guard') } },
      policy: { kind: 'policy', source: { type: 'local', path: at('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: at('workflows') }, include: ['.shared', 'hornbook-selftest'] },
      ...extra,
    },
  });
  return dir;
}

function userProject() {
  const dir = path.join(tmp, `project-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  writeFile(path.join(dir, 'AGENTS.md'), 'user agents\n');
  writeFile(path.join(dir, 'CLAUDE.md'), 'user claude\n');
  writeFile(path.join(dir, '.claude/settings.json'), '{"theme":"mine"}\n');
  writeFile(path.join(dir, '.claude/skills/user-skill/SKILL.md'), 'user\n');
  writeFile(path.join(dir, '.codex/config.toml'), 'model = "x"\n\n[profiles.a]\nb = 1\n');
  return dir;
}

function snapshot(dir, paths) {
  return Object.fromEntries(paths.map((p) => [p, fs.readFileSync(path.join(dir, p), 'utf8')]));
}
const USER_FILES = ['AGENTS.md', 'CLAUDE.md', '.claude/settings.json', '.claude/skills/user-skill/SKILL.md'];

before(() => {
  tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-test-'));
  process.env.HB_HOME = path.join(tmp, 'home');
  upstream(path.join(tmp, 'up'));
});
after(() => removeFolder(tmp));

test('skill warnings cover untracked and shadowed skills', () => {
  const p = userProject();
  const skill = (name, content = 'project') => writeFile(path.join(p, `.claude/skills/${name}/SKILL.md`), content);
  const personal = (name, content) => writeFile(path.join(process.env.HB_HOME, `.claude/skills/${name}/SKILL.md`), content);
  skill('tracked');
  skill('owned');
  skill('same');
  skill('hb-plugin');
  personal('owned', 'different');
  personal('same', 'project');
  personal('hb-plugin', 'different');
  personal('missing', 'different');
  const ledger = { files: Object.fromEntries(['owned/SKILL.md', 'owned/extra', 'same/SKILL.md', 'hb-plugin/SKILL.md', 'missing/SKILL.md'].map((f) => [`.claude/skills/${f}`, 'hash'])) };
  assert.deepEqual(skillWarnings(p, ledger).length, 1);
  assert.match(skillWarnings(p, ledger)[0], /personal skill owned.*takes precedence.*different content/);
  sh(p, 'init', '-q');
  sh(p, 'add', '.claude/skills/tracked/SKILL.md');
  const warnings = skillWarnings(p, ledger);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /user-skill.*missing from git worktrees.*Claude Code.*main checkout/);
  assert.match(warnings[1], /personal skill owned/);
  sh(p, 'add', '.claude/skills/user-skill/SKILL.md');
  personal('owned', 'project');
  assert.deepEqual(skillWarnings(p, ledger), []);
});

test('skill warnings appear in doctor without an active release', () => {
  const p = userProject();
  sh(p, 'init', '-q');
  assert.match(doctor(p).warnings.join('\n'), /user-skill.*missing from git worktrees/);
});

test('picks the newest stable tag inside the constraint', () => {
  const refs = 'a\trefs/tags/v1.0.0\nb\trefs/tags/v1.2.0\nc\trefs/tags/v1.2.0^{}\nd\trefs/tags/v2.0.0\ne\trefs/tags/v2.1.0-rc.1\nf\trefs/tags/dev-9.9.9\n';
  assert.deepEqual(latestStable(refs, '1'), { tag: 'v1.2.0', version: '1.2.0', commit: 'c' });
  assert.equal(latestStable(refs).version, '2.0.0');
  assert.equal(latestStable(refs, '3'), null);
});

test('composes remote and local components into a locked release', async () => {
  const dir = builderProject();
  const { dir: rel } = await buildRelease(dir);
  const lock = readJson(path.join(dir, 'harness.lock.json'));
  assert.equal(lock.components.up.version, '1.1.0');
  assert.match(lock.components.up.commit, /^[0-9a-f]{40}$/);
  assert.equal(lock.components.up.license, 'MIT');
  assert.equal(lock.components.mine.snapshot, 'content');
  assert.ok(lock.components.mine.treeSha256);
  assert.match(fs.readFileSync(path.join(rel, 'skills/up-skill/SKILL.md'), 'utf8'), /two/);
  const release = readJson(path.join(rel, 'release.json'));
  assert.ok(release.builder.fingerprint);
  assert.deepEqual(release.gates['hornbook-selftest'], ['provenance', 'required-check', 'verdict-gate', 'final-gate']);
});

test('diff compares built releases in text and JSON', async () => {
  const dir = builderProject();
  const first = await buildRelease(dir);
  const manifest = readJson(path.join(dir, 'harness.json'));
  manifest.version = '1.0.1';
  manifest.policy = { append: ['New rule'] };
  manifest.checks = { ok: 'new check', added: 'test' };
  manifest.archon.model = 'new-model';
  delete manifest.components.mine;
  writeJson(path.join(dir, 'harness.json'), manifest);
  const second = await buildRelease(dir);
  const cli = path.join(repoRoot, 'bin/hb.mjs');
  const json = JSON.parse(execFileSync(process.execPath, [cli, 'diff', first.dir, second.dir, '--json'], { encoding: 'utf8', windowsHide: true }));
  assert.ok(json.components.some((line) => line.startsWith('- mine ')));
  assert.equal(json.policy, 'changed');
  // No step differs between the two releases, only the release id and digest the build writes into every workflow.
  assert.deepEqual([...new Set(Object.values(json.workflows))], ['unchanged']);
  assert.deepEqual(json.checks.ok, { from: 'node -e 0', to: 'new check' });
  assert.deepEqual(json.archon.model, { from: 'm', to: 'new-model' });
  const output = execFileSync(process.execPath, [cli, 'diff', first.dir, second.dir], { encoding: 'utf8', windowsHide: true });
  assert.match(output, /Policy: changed/);
  assert.match(output, /- mine /);
});

test('a pinned lock survives upstream moving; update shows the diff', async () => {
  const dir = builderProject();
  await lockProject(dir);
  const first = readJson(path.join(dir, 'harness.lock.json')).components.up.commit;
  const up = path.join(tmp, 'up');
  writeFile(path.join(up, 'skills/up-skill/SKILL.md'), '---\nname: up-skill\ndescription: x\n---\nfour\n');
  sh(up, 'add', '-A');
  sh(up, 'commit', '-qm', 'four');
  sh(up, 'tag', 'v1.2.0');
  await lockProject(dir);
  assert.equal(readJson(path.join(dir, 'harness.lock.json')).components.up.commit, first);
  const { diff } = await lockProject(dir, { refresh: true });
  assert.deepEqual(diff, ['~ up 1.1.0 -> 1.2.0']);
});

test('install preserves user content, is idempotent, and uninstall removes only owned files', async () => {
  const { dir: rel } = await buildRelease(builderProject());
  const p = userProject();
  const original = snapshot(p, USER_FILES);
  const first = install(p, rel);
  assert.equal(first.activated, true);
  assert.ok(fs.existsSync(path.join(p, '.claude/skills/hb-core/.claude-plugin/plugin.json')));
  assert.ok(fs.existsSync(path.join(p, '.agents/skills/my-skill/SKILL.md')));
  assert.ok(fs.existsSync(path.join(p, '.archon/workflows/hornbook/hornbook-selftest/hornbook-selftest.yaml')));
  assert.deepEqual(snapshot(p, USER_FILES), original);
  const toml = fs.readFileSync(path.join(p, '.codex/config.toml'), 'utf8');
  assert.ok(toml.indexOf('developer_instructions') < toml.indexOf('[profiles.a]'));
  assert.deepEqual(verify(p), []);

  const ledger = fs.readFileSync(statePath(p, 'ledger.json'), 'utf8');
  assert.equal(install(p, rel).noop, true);
  assert.equal(fs.readFileSync(statePath(p, 'ledger.json'), 'utf8'), ledger);

  const res = uninstall(p);
  assert.deepEqual(res.kept, []);
  assert.deepEqual(snapshot(p, USER_FILES), original);
  assert.equal(fs.readFileSync(path.join(p, '.codex/config.toml'), 'utf8'), 'model = "x"\n\n[profiles.a]\nb = 1\n');
  assert.equal(fs.existsSync(statePath(p, 'ledger.json')), false);
  assert.equal(fs.existsSync(statePath(p, 'active.json')), false);
  assert.ok(fs.existsSync(statePath(p, 'releases')), 'the saved releases stay');
  assert.ok(fs.existsSync(statePath(p, '.gitignore')), 'git ignores what stays');
  assert.equal(fs.existsSync(path.join(p, '.archon')), false);
  assert.equal(fs.existsSync(path.join(p, '.agents')), false);
});

test('a collision refuses before writing anything', async () => {
  const { dir: rel } = await buildRelease(builderProject());
  const p = userProject();
  writeFile(path.join(p, '.claude/skills/hb-core/mine.md'), 'user file\n');
  assert.throws(() => install(p, rel), /collision: .*hb-core\/mine\.md/);
  assert.equal(fs.existsSync(path.join(p, '.archon')), false);
  assert.equal(readActive(p).release, null);
});

test('user developer_instructions are kept and reported', async () => {
  const { dir: rel } = await buildRelease(builderProject());
  const p = userProject();
  writeFile(path.join(p, '.codex/config.toml'), 'developer_instructions = "mine"\n');
  const res = install(p, rel);
  assert.equal(fs.readFileSync(path.join(p, '.codex/config.toml'), 'utf8'), 'developer_instructions = "mine"\n');
  assert.match(res.skipped.join(), /developer_instructions/);
});

test('retry after an interrupted activation adopts matching files', async () => {
  const b = builderProject();
  const { dir: rel } = await buildRelease(b);
  const p = userProject();
  install(p, rel, { activateNow: false });
  const src = path.join(rel, 'claude/hb-core/hooks/hooks.json');
  writeFile(path.join(p, '.claude/skills/hb-core/hooks/hooks.json'), fs.readFileSync(src));
  const res = activate(p, readJson(path.join(rel, 'release.json')).id);
  assert.equal(res.adopted, 1);
  assert.deepEqual(verify(p), []);
});

test('candidates and component edits leave the active harness pinned; rollback restores it', async () => {
  const b = builderProject();
  const { dir: rel1 } = await buildRelease(b);
  const p = userProject();
  install(p, rel1);
  const pinned = fs.readFileSync(path.join(p, '.agents/skills/my-skill/SKILL.md'), 'utf8');

  writeFile(path.join(b, 'mine/my-skill/SKILL.md'), '---\nname: my-skill\ndescription: x\n---\nedited\n');
  const { dir: rel2, id: id2 } = await buildRelease(b, { bump: 'minor' });
  assert.equal(readActive(p).release, 'fixture-1.0.0');
  assert.equal(fs.readFileSync(path.join(p, '.agents/skills/my-skill/SKILL.md'), 'utf8'), pinned);

  install(p, rel2, { activateNow: false });
  assert.equal(readActive(p).release, 'fixture-1.0.0');
  activate(p, id2);
  assert.match(fs.readFileSync(path.join(p, '.agents/skills/my-skill/SKILL.md'), 'utf8'), /edited/);
  activate(p, id2);
  assert.equal(readActive(p).previous, 'fixture-1.0.0');
  writeFile(path.join(p, 'harness.json'), 'user config edit');
  writeFile(path.join(p, 'harness.lock.json'), 'user lock edit');
  const result = spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), 'rollback', '--project', p], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /the manifest and the lock remain as they were/);
  assert.match(result.stderr, /git status and git diff/);
  assert.equal(fs.readFileSync(path.join(p, 'harness.json'), 'utf8'), 'user config edit');
  assert.equal(fs.readFileSync(path.join(p, 'harness.lock.json'), 'utf8'), 'user lock edit');
  assert.equal(readActive(p).release, 'fixture-1.0.0');
  assert.equal(fs.readFileSync(path.join(p, '.agents/skills/my-skill/SKILL.md'), 'utf8'), pinned);
  assert.deepEqual(readActive(p).history.map((h) => h.action), ['activate', 'activate', 'activate', 'rollback']);
});

test('disabling a component only needs a manifest change', async () => {
  const b = builderProject();
  await buildRelease(b);
  setComponent(b, 'read-guard', { enabled: false });
  const { dir } = await buildRelease(b, { bump: 'patch' });
  assert.equal(fs.existsSync(path.join(dir, 'claude/hb-read-guard')), false);
  assert.equal(readJson(path.join(dir, 'release.json')).components['read-guard'].enabled, false);
});

test('edited owned files block rollback and survive uninstall', async () => {
  const b = builderProject();
  const { dir: rel1 } = await buildRelease(b);
  writeFile(path.join(b, 'mine/my-skill/SKILL.md'), '---\nname: my-skill\ndescription: x\n---\nv2\n');
  const { dir: rel2 } = await buildRelease(b, { bump: 'patch' });
  const p = userProject();
  install(p, rel1);
  install(p, rel2);
  const edited = path.join(p, '.agents/skills/my-skill/SKILL.md');
  fs.appendFileSync(edited, 'local edit\n');
  assert.match(verify(p).join(), /modified/);
  assert.throws(() => rollback(p), /modified/);
  assert.equal(readActive(p).release, 'fixture-1.0.1');
  assert.deepEqual(uninstall(p).kept, ['.agents/skills/my-skill/SKILL.md']);
  assert.match(fs.readFileSync(edited, 'utf8'), /local edit/);
});

test('a project extends a base and adds its own component', async () => {
  const base = builderProject();
  const p = userProject();
  writeFile(path.join(p, 'extra/extra-skill/SKILL.md'), '---\nname: extra-skill\ndescription: x\n---\nx\n');
  writeJson(path.join(p, 'harness.json'), {
    name: 'child', version: '0.1.0', extends: path.join(base, 'harness.json'),
    policy: { append: ['Project rule: always X.'] },
    components: { extra: { kind: 'skills', source: { type: 'local', path: 'extra' } }, 'read-guard': null },
  });
  const { dir } = await buildRelease(p);
  const release = readJson(path.join(dir, 'release.json'));
  assert.ok(release.skills['extra-skill'] && release.skills['up-skill']);
  assert.equal(release.components['read-guard'], undefined);
  assert.match(fs.readFileSync(path.join(dir, 'policy.md'), 'utf8'), /Project rule/);
});

test('reuses an identical user skill instead of copying it', async () => {
  const b = builderProject();
  const m = readJson(path.join(b, 'harness.json'));
  m.components.mine.reuse = 'user-if-identical';
  writeJson(path.join(b, 'harness.json'), m);
  const { dir } = await buildRelease(b);
  const home = process.env.HB_HOME;
  fs.cpSync(path.join(b, 'mine/my-skill'), path.join(home, '.agents/skills/my-skill'), { recursive: true });
  const p = userProject();
  assert.equal(install(p, dir).reused, 1);
  assert.equal(fs.existsSync(path.join(p, '.agents/skills/my-skill')), false);
  assert.ok(fs.existsSync(path.join(p, '.claude/skills/my-skill/SKILL.md')));
  fs.rmSync(path.join(home, '.agents'), { recursive: true });
  assert.match(verify(p).join(), /reused skill \.agents\/skills\/my-skill: your own copy changed or is missing; run hb apply/);
  assert.equal(install(p, dir).noop, undefined);
  assert.ok(fs.existsSync(path.join(p, '.agents/skills/my-skill/SKILL.md')));
  assert.deepEqual(verify(p), []);
});

test('build rejects a skill outside the workflow allowlist', async () => {
  const b = builderProject();
  const wf = path.join(b, 'wf');
  fs.cpSync(components('workflows'), wf, { recursive: true });
  fs.appendFileSync(path.join(wf, 'hornbook-selftest/hornbook-selftest.yaml'), '# {{skill:ds-ship}}\n');
  const m = readJson(path.join(b, 'harness.json'));
  m.components.workflows.source.path = wf;
  writeJson(path.join(b, 'harness.json'), m);
  await assert.rejects(buildRelease(b), /ds-ship is not in archon\.workflowSkills/);
});

test('gate rules reject skippable gates', () => {
  const ok = '  - id: a # hb:gate\n    bash: x\n';
  assert.deepEqual(checkGateRules('w', ok), ['a']);
  assert.throws(() => checkGateRules('w', '  - id: a # hb:gate\n    when: "x"\n'), /must not use when/);
  const conditional = '  - id: a\n    when: "x"\n  - id: b # hb:gate\n    depends_on: [a]\n';
  assert.throws(() => checkGateRules('w', conditional), /conditional ancestors/);
  assert.deepEqual(checkGateRules('w', `${conditional}    trigger_rule: all_done\n`), ['b']);
  assert.throws(() => checkGateRules('w', '  - id: a\n'), /no # hb:gate/);
  assert.throws(() => checkGateRules('w', `${ok}      test "$a.output.verdict" = approve\n`), /assign node output/);
  assert.deepEqual(checkGateRules('w', `${ok}    when: "$a.output.x == 'y'"\n`.replace('    when', '  - id: b\n    when')), ['a']);
});

test('in-run gate passes on an activated project, including CRLF checkouts, and fails on drift', async () => {
  const { dir: rel, id } = await buildRelease(builderProject());
  const p = userProject();
  install(p, rel);
  const yaml = fs.readFileSync(path.join(p, '.archon/workflows/hornbook/hornbook-selftest/hornbook-selftest.yaml'), 'utf8');
  const digest = yaml.match(/verify \S+ ([0-9a-f]{64})/)[1];
  const gate = (...a) => spawnSync(process.execPath, ['.archon/workflows/hornbook/.shared/gate.mjs', ...a], { cwd: p, encoding: 'utf8', windowsHide: true });
  assert.equal(gate('verify', id, digest).status, 0);
  const hooks = path.join(p, '.claude/skills/hb-core/hooks/hooks.json');
  fs.writeFileSync(hooks, fs.readFileSync(hooks, 'utf8').replace(/\r?\n/g, '\r\n'));
  assert.equal(gate('verify', id, digest).status, 0);
  fs.appendFileSync(hooks, ' ');
  const bad = gate('verify', id, digest);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /drifted/);
  assert.match(gate('verify', 'other-1.0.0', digest).stderr, /activation not pushed/);
});

test('read-guard denies unbounded reads of large files only', () => {
  const big = path.join(tmp, 'big.txt');
  fs.writeFileSync(big, 'x\n'.repeat(2100));
  const small = path.join(tmp, 'small.txt');
  fs.writeFileSync(small, 'x\n');
  const hook = (input) => spawnSync(process.execPath, [path.join(components('hb-read-guard'), 'hooks/guard.mjs')], { input: JSON.stringify({ tool_input: input }), encoding: 'utf8', windowsHide: true });
  assert.match(hook({ file_path: big }).stdout, /"deny"/);
  assert.equal(hook({ file_path: big, offset: 1, limit: 10 }).stdout, '');
  assert.equal(hook({ file_path: small }).stdout, '');
  assert.equal(hook({ file_path: path.join(tmp, 'absent') }).status, 0);
});


test('installed harness ignores retained task context snapshots', async () => {
  const { dir: rel } = await buildRelease(builderProject());
  const p = userProject();
  install(p, rel);
  sh(p, 'init', '-q');
  const file = statePath(p, 'task-context/packet.json');
  writeFile(file, '{"retained":true}\n');
  assert.equal(sh(p, 'check-ignore', '.hornbook/task-context/packet.json').trim(), '.hornbook/task-context/packet.json');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"retained":true}\n');
});

test('clone sync preserves tracked state and local ownership', async () => {
  const { dir: rel } = await buildRelease(builderProject());
  for (const mode of ['absent', 'tracked', 'conflict', 'becomes-tracked', 'legacy-ignore']) {
    const p = userProject();
    fs.rmSync(path.join(p, '.codex/config.toml'));
    install(p, rel);
    if (mode === 'legacy-ignore') {
      const ignore = statePath(p, '.gitignore');
      fs.writeFileSync(ignore, fs.readFileSync(ignore, 'utf8').replace('local.json\n', ''));
    }
    const config = path.join(p, '.codex/config.toml');
    if (mode === 'absent') fs.rmSync(config);
    if (mode === 'conflict') writeFile(config, 'model = "other"\n');
    if (mode !== 'becomes-tracked') fs.rmSync(statePath(p, 'local.json'));
    sh(p, 'init', '-q');
    sh(p, 'config', 'user.email', 't@t');
    sh(p, 'config', 'user.name', 't');
    sh(p, 'add', '-A');
    sh(p, 'commit', '-qm', 'fixture');
    const tracked = mode === 'absent' ? null : fs.readFileSync(config, 'utf8');
    const state = snapshot(p, ['.hornbook/ledger.json', '.hornbook/active.json', '.hornbook/.gitignore']);
    assert.equal(readJson(statePath(p, 'ledger.json')).entries, undefined);
    for (let i = 0; i < 2; i++) {
      const result = syncLocal(p);
      if (mode === 'conflict') assert.match(result.skipped.join(), /tracked/);
      assert.deepEqual(snapshot(p, Object.keys(state)), state);
      assert.equal(sh(p, 'status', '--porcelain'), '');
      const cli = spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), 'sync', '--project', p], { encoding: 'utf8', windowsHide: true });
      assert.equal(cli.status, 0, cli.stderr);
      assert.equal(sh(p, 'status', '--porcelain'), '');
    }
    if (tracked) assert.equal(fs.readFileSync(config, 'utf8'), tracked);
    uninstall(p);
    if (tracked) assert.equal(fs.readFileSync(config, 'utf8'), tracked);
  }
});

test('activation and uninstall tolerate missing local state', async () => {
  const { dir: rel } = await buildRelease(builderProject());
  const p = userProject();
  const { id } = install(p, rel);
  fs.rmSync(statePath(p, 'local.json'));
  activate(p, id);
  fs.rmSync(statePath(p, 'local.json'));
  assert.doesNotThrow(() => uninstall(p));
});


test('regression: active release records content for recovery', async () => {
  const b = builderProject(); const rel = await buildRelease(b); install(b, rel.dir);
  assert.equal(readActive(b).content, readJson(path.join(rel.dir, 'release.json')).content);
});

test('regression: local lock does not depend on git commit', async () => {
  const b = builderProject(); sh(b, 'init', '-q'); sh(b, 'config', 'user.email', 't@t'); sh(b, 'config', 'user.name', 't');
  await lockProject(b); sh(b, 'add', 'mine'); sh(b, 'commit', '-qm', 'inputs');
  const before = fs.readFileSync(path.join(b, 'harness.lock.json'), 'utf8'); await lockProject(b);
  assert.equal(fs.readFileSync(path.join(b, 'harness.lock.json'), 'utf8'), before);
});

test('regression: changed source constraint is resolved again', async () => {
  const b = builderProject(); await lockProject(b); const m = readJson(path.join(b, 'harness.json'));
  m.components.up.source.constraint = '9'; writeJson(path.join(b, 'harness.json'), m);
  await assert.rejects(lockProject(b), /no stable release matches/);
});

test('regression: activation rejects modified release', async () => {
  const b = builderProject(); const rel = await buildRelease(b); const p = userProject(); install(p, rel.dir, { activateNow: false });
  writeFile(statePath(p, 'releases', rel.id, 'policy.md'), 'tampered');
  assert.throws(() => activate(p, rel.id), /content/);
});

test('missing release is rebuilt only when its content matches active state', async () => {
  const b = builderProject(); const rel = await buildRelease(b); install(b, rel.dir);
  const dest = statePath(b, 'releases', rel.id);
  fs.rmSync(dest, { recursive: true });
  assert.equal(await recoverRelease(b), true);
  assert.equal(readJson(path.join(dest, 'release.json')).content, readActive(b).content);
  fs.rmSync(dest, { recursive: true });
  writeFile(path.join(b, 'mine/my-skill/SKILL.md'), 'changed');
  await assert.rejects(recoverRelease(b), /mismatch/);
  assert.equal(fs.existsSync(dest), false);
});

// DH-3189: a folder that is half there. Every file with its content and its time, so an untouched one is told from one written again.
const folderState = (dir) => Object.fromEntries(walk(dir).map((f) => [f, `${hashFile(path.join(dir, f))} ${fs.statSync(path.join(dir, f)).mtimeMs}`]));

test('a release folder that lost files gets just those back, and one with a changed or added file is left as it is', async () => {
  const b = builderProject(); const rel = await buildRelease(b); install(b, rel.dir);
  const dest = statePath(b, 'releases', rel.id);
  const lost = ['policy.md', 'harness.lock.json', 'archon/hornbook/.shared/limits.json'];
  for (const gone of [lost, ['release.json'], walk(dest).filter((f) => f !== 'policy.md')]) {
    const whole = folderState(dest);
    for (const f of gone) fs.rmSync(path.join(dest, f));
    forgetWhole(); // each round stands for a command of its own
    assert.equal(await recoverRelease(b), true);
    const back = folderState(dest);
    assert.deepEqual(Object.keys(back), Object.keys(whole));
    assert.ok(readRelease(b, rel.id).release);
    for (const f of Object.keys(whole)) if (!gone.includes(f)) assert.equal(back[f], whole[f], `${f} is left alone`);
  }
  const limits = path.join(dest, lost[2]), text = fs.readFileSync(limits);
  for (const spoil of [() => writeFile(limits, '{}'), () => { fs.writeFileSync(limits, text); writeFile(path.join(dest, 'mine.md'), 'mine'); }]) {
    spoil();
    fs.rmSync(path.join(dest, 'policy.md'), { force: true });
    const before = folderState(dest);
    forgetWhole();
    await assert.rejects(recoverRelease(b), /active release fixture-1\.0\.0 .*not whole.*; next: /s);
    const { stdout } = spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), 'doctor', '--project', b], { encoding: 'utf8', windowsHide: true });
    assert.doesNotMatch(stdout, /rebuild failed/);
    assert.equal(stdout.match(/^next: .*then hb doctor again|^next: .*hb doctor then builds it again/gm)?.length, 1, stdout);
    assert.deepEqual(folderState(dest), before, 'nothing is changed');
  }
});

test('a whole release folder costs a command one proof at most, and hb brief and hb task none', async (t) => {
  const b = builderProject(); const rel = await buildRelease(b); install(b, rel.dir);
  const dir = statePath(b, 'releases', rel.id), read = fs.readFileSync;
  let opened = 0;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => { if (String(file).startsWith(dir)) opened++; return read(file, ...rest); });
  const cost = async (act) => { opened = 0; await act(); return opened; };
  const proof = await cost(() => readRelease(b, rel.id));
  assert.ok(proof > 20);
  forgetWhole();
  assert.equal(await cost(() => recoverRelease(b)), proof);
  forgetWhole();
  // No check setup is set, so each of these readers finds its file absent.
  assert.ok(await cost(() => { for (let i = 0; i < 10; i++) assert.equal(setupOf(b, rel.id), null); }) <= proof);

  const { project, root } = setup(1);
  recordScript(project);
  const folder = statePath(project, 'releases/fx-1.0.0');
  // limits.json and check-limit.json are in every release with workflows.
  const { content } = writeRelease(folder, { 'archon/hornbook/.shared/limits.json': {}, 'archon/hornbook/.shared/check-limit.json': { seconds: 300 }, ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`skills/x/${i}.md`, 'x'])) }, { skills: {}, gates: {}, tools: {} });
  writeJson(statePath(project, 'active.json'), { release: 'fx-1.0.0', content });
  const count = path.join(root, 'opened.txt'), shim = path.join(root, 'count.cjs');
  fs.writeFileSync(shim, `const fs = require('fs'), read = fs.readFileSync;
fs.readFileSync = (file, ...rest) => { if (String(file).startsWith(${JSON.stringify(folder)})) fs.appendFileSync(${JSON.stringify(count)}, file + '\\n'); return read(file, ...rest); };
require('module').syncBuiltinESMExports();\n`);
  // What each opened before DH-3189.
  for (const [args, most, proofs] of [[['brief'], 61, 1], [['task', 'show', 'DH-1'], 4, 0]]) {
    fs.writeFileSync(count, '');
    const r = spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), ...args, '--project', project], { cwd: project, encoding: 'utf8', windowsHide: true, env: { ...process.env, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` } });
    assert.equal(r.status, 0, r.stderr);
    const files = read(count, 'utf8').split('\n').filter(Boolean);
    assert.ok(files.length <= most, `hb ${args.join(' ')} opened ${files.length} release files`);
    // Its look for an altered release is the one proof hb brief already made.
    assert.equal(files.filter((f) => f.replaceAll('\\', '/').endsWith('/x/0.md')).length, proofs);
  }
});

test('pinned remote snapshot tampering is refused', async () => {
  const b = builderProject(); await lockProject(b);
  const lock = readJson(path.join(b, 'harness.lock.json'));
  const file = path.join(storeDir(), 'cache/git', lock.components.up.commit, 'skills/up-skill/SKILL.md');
  const original = fs.readFileSync(file);
  try {
    fs.writeFileSync(file, 'tampered');
    await assert.rejects(lockProject(b), /treeSha256 mismatch/);
    await assert.rejects(lockProject(b, { refresh: true }), /treeSha256 mismatch/);
    assert.deepEqual(readJson(path.join(b, 'harness.lock.json')), lock);
  } finally { fs.writeFileSync(file, original); }
});

test('changed constraint cannot accept tampered snapshot at the same commit', async () => {
  const b = builderProject(); await lockProject(b);
  const lock = readJson(path.join(b, 'harness.lock.json'));
  const file = path.join(storeDir(), 'cache/git', lock.components.up.commit, 'skills/up-skill/SKILL.md');
  const original = fs.readFileSync(file);
  const manifest = readJson(path.join(b, 'harness.json'));
  manifest.components.up.source.constraint = lock.components.up.version;
  writeJson(path.join(b, 'harness.json'), manifest);
  try {
    fs.writeFileSync(file, 'tampered');
    await assert.rejects(lockProject(b), /treeSha256 mismatch/);
  } finally { fs.writeFileSync(file, original); }
});

test('tool source constraint changes resolve a new pin', async () => {
  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, text: async () => `${'a'.repeat(64)}  tool.zip` });
  try {
    const tool = { kind: 'tool', source: { type: 'github-release', url: path.join(tmp, 'up'), constraint: '1' }, assets: { win: 'tool.zip' } };
    const first = await resolveComponent('tool', tool);
    tool.source.constraint = '9';
    await assert.rejects(resolveComponent('tool', tool, first), /no stable release/);
  } finally { globalThis.fetch = fetchOriginal; }
});

test('each CLI entry recovers a missing release and doctor reports failure', async () => {
  const b = builderProject(); const rel = await buildRelease(b); install(b, rel.dir);
  const dest = statePath(b, 'releases', rel.id);
  const cli = path.join(repoRoot, 'bin/hb.mjs');
  for (const [cmd, ...args] of [['sync'], ['tools'], ['doctor'], ['run', 'absent-workflow']]) {
    fs.rmSync(dest, { recursive: true, force: true });
    const result = spawnSync(process.execPath, [cli, cmd, ...args, '--project', b], { encoding: 'utf8', windowsHide: true });
    assert.doesNotMatch(result.stdout + result.stderr, /ENOENT/);
    assert.ok(fs.existsSync(dest), cmd);
    if (cmd === 'doctor') assert.match(result.stdout, /rebuilt successfully/);
  }
  fs.rmSync(dest, { recursive: true });
  writeFile(path.join(b, 'mine/my-skill/SKILL.md'), 'changed');
  const failed = spawnSync(process.execPath, [cli, 'doctor', '--project', b], { encoding: 'utf8', windowsHide: true });
  assert.match(failed.stdout, /rebuild failed/);
  assert.doesNotMatch(failed.stderr, /ENOENT/);
});

test('verify detects stray managed files', () => {
  const p = userProject();
  for (const name of ['.archon/workflows/hornbook/node_modules/stray', '.claude/skills/hb-test/.git/stray']) writeFile(path.join(p, name), 'stray');
  assert.match(verify(p).join('\n'), /node_modules\/stray/);
  assert.match(verify(p).join('\n'), /hb-test\/\.git\/stray/);
});

test('host run verification blocks undeclared gates and nested stray files', () => {
  const p = userProject();
  const wt = path.join(tmp, `worktree-${++n}`);
  fs.mkdirSync(wt, { recursive: true });
  const release = { id: 'test', gates: { gated: ['done'] }, tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } } };
  writeJson(statePath(p, 'active.json'), { release: 'test' });
  writeJson(statePath(p, 'releases/test/release.json'), release);
  writeJson(statePath(p, 'ledger.json'), { files: {}, preexisting: {}, reused: {} });
  const tool = path.join(storeDir(), 'tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  placeStandIn(tool);
  const shim = path.join(tmp, 'archon-fixture.cjs');
  writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(${JSON.stringify(JSON.stringify({ working_path: wt, nodes: [{ nodeId: 'done', state: 'completed' }], status: 'completed' }))}); process.exit(0);`);
  const previous = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
  try {
    const noGates = verifyRun(p, 'one', 'unknown');
    assert.equal(noGates.verdict, 'blocked');
    assert.ok(noGates.problems.includes('workflow has no declared gates'));
    writeFile(path.join(wt, '.archon/workflows/hornbook/node_modules/stray'), 'stray');
    const stray = verifyRun(p, 'two', 'gated');
    assert.equal(stray.verdict, 'blocked');
    assert.match(stray.problems.join('\n'), /node_modules\/stray/);
    const ledgerPath = statePath(p, 'ledger.json');
    const ledger = readJson(ledgerPath);
    ledger.reused['agents:missing-skill'] = 'expected';
    writeJson(ledgerPath, ledger);
    const reused = verifyRun(p, 'three', 'gated');
    assert.equal(reused.verdict, 'blocked');
    assert.match(reused.problems.join('\n'), /reused skill \.agents\/skills\/missing-skill: your own copy changed or is missing; run hb apply/);
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous;
  }
});

test('workflow gate detects unledgered nested files and tolerates absent Claude skills', () => {
  const p = path.join(tmp, `codex-gate-${++n}`);
  writeJson(statePath(p, 'ledger.json'), { release: 'test', files: {}, preexisting: {} });
  const gate = components('workflows/.shared/gate.mjs');
  const emptyDigest = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const invoke = () => spawnSync(process.execPath, [gate, 'verify', 'test', emptyDigest], { cwd: p, encoding: 'utf8', windowsHide: true });
  assert.equal(invoke().status, 0);
  const skill = '.agents/skills/owned/SKILL.md';
  writeFile(path.join(p, skill), 'owned');
  writeJson(statePath(p, 'ledger.json'), { release: 'test', files: { [skill]: hashFile(path.join(p, skill)) }, preexisting: {} });
  writeFile(path.join(p, '.agents/skills/owned/nested/stray'), 'stray');
  assert.match(invoke().stderr, /owned\/nested\/stray/);
  fs.rmSync(path.join(p, '.agents/skills/owned'), { recursive: true });
  writeJson(statePath(p, 'ledger.json'), { release: 'test', files: {}, preexisting: {} });
  writeFile(path.join(p, '.archon/workflows/hornbook/node_modules/stray'), 'stray');
  const result = invoke();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /node_modules\/stray/);
});

test('local remotes distinguish projects with the same basename', () => {
  const paths = ['one', 'two'].map((parent) => path.join(tmp, parent, 'same'));
  for (const p of paths) { fs.mkdirSync(p, { recursive: true }); sh(p, 'init', '-q', '-b', 'main'); }
  const remotes = paths.map((p) => initProject(p, { localRemote: true }).remote);
  assert.notEqual(remotes[0], remotes[1]);
  for (let i = 0; i < paths.length; i++) assert.equal(sh(paths[i], 'remote', 'get-url', 'origin').trim(), remotes[i]);
});

test('codex-only doctor handles absent Claude skills and leaves skill use unknown', () => {
  const p = path.join(tmp, `codex-doctor-${++n}`);
  fs.mkdirSync(p, { recursive: true });
  const release = { id: 'test', components: { ds: { kind: 'plugin', enabled: true, version: '1' }, ponytail: { kind: 'skills', enabled: true, version: '1' } }, plugins: [], skills: {}, tools: {} };
  writeJson(statePath(p, 'active.json'), { release: 'test' });
  writeJson(statePath(p, 'releases/test/release.json'), release);
  writeFile(statePath(p, 'runs.jsonl'), JSON.stringify({ release: 'test', verdict: 'passed', workflow: 'hornbook-task' }) + '\n');
  const report = doctor(p);
  assert.ok(report.warnings.includes('set checks in hornbook.json'));
  assert.equal(report.components.find((c) => c.id === 'ds').exercised, 'unknown');
  assert.equal(report.components.find((c) => c.id === 'ponytail').exercised, 'unknown');
});

test('preexisting matching files remain unowned and survive uninstall', async () => {
  const { dir: rel, id } = await buildRelease(builderProject());
  const p = userProject();
  const name = '.claude/skills/hb-core/hooks/hooks.json';
  writeFile(path.join(p, name), fs.readFileSync(path.join(rel, 'claude/hb-core/hooks/hooks.json')));
  install(p, rel);
  assert.ok(readJson(statePath(p, 'ledger.json')).preexisting[name]);
  activate(p, id);
  uninstall(p);
  assert.ok(fs.existsSync(path.join(p, name)));
});

test('pending writes survive repeated interrupted retries and uninstall', async () => {
  const { dir: rel, id } = await buildRelease(builderProject());
  const p = userProject();
  install(p, rel, { activateNow: false });
  const copy = fs.copyFileSync;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      let count = 0;
      fs.copyFileSync = (...args) => { if (++count === 2) throw new Error('interrupted'); return copy(...args); };
      assert.throws(() => activate(p, id), /interrupted/);
    }
  } finally { fs.copyFileSync = copy; }
  const pending = readJson(statePath(p, 'pending.json'));
  const names = Object.keys(pending.files).filter((name) => fs.existsSync(path.join(p, name)));
  assert.ok(names.length >= 2);
  uninstall(p);
  assert.ok(names.every((name) => !fs.existsSync(path.join(p, name))));
});

test('empty gate checks fail with configuration guidance', () => {
  const p = userProject();
  writeJson(path.join(p, '.archon/workflows/hornbook/.shared/checks.json'), {});
  const result = spawnSync(process.execPath, [components('workflows/.shared/gate.mjs'), 'checks', p], { cwd: p, encoding: 'utf8', windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /set checks in hornbook.json/);
});

test('exclude ownership survives missing local state', async () => {
  const { dir: rel } = await buildRelease(builderProject());
  const p = userProject();
  sh(p, 'init', '-q');
  const exclude = path.join(p, '.git/info/exclude');
  fs.appendFileSync(exclude, '\n.codex/config.toml\n');
  install(p, rel);
  fs.rmSync(statePath(p, 'local.json'));
  uninstall(p);
  const text = fs.readFileSync(exclude, 'utf8');
  assert.match(text, /^\.codex\/config\.toml$/m);
  assert.doesNotMatch(text, /\*\*\/\.hornbook\/local\.json/);
});

test('activation preserves malformed hooks and reports the skip', async () => {
  const { dir: rel } = await buildRelease(builderProject());
  const p = userProject();
  const file = path.join(p, '.codex/hooks.json');
  writeFile(file, '{invalid');
  const result = install(p, rel);
  assert.match(result.skipped.join(), /hooks.json.*invalid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{invalid');
});

test('owned skill directories report stray files', async () => {
  const { dir } = await buildRelease(builderProject());
  const p = userProject();
  install(p, dir);
  for (const base of ['.agents/skills/my-skill', '.claude/skills/my-skill']) {
    writeFile(path.join(p, base, 'nested/stray'), 'stray');
    assert.match(verify(p).join('\n'), new RegExp(`${base}/nested/stray`));
  }
});

test('invalid hook shapes survive activation and local sync', async () => {
  const { dir } = await buildRelease(builderProject());
  for (const content of ['null', '{"hooks":null}', '{"hooks":{"PreToolUse":{}}}']) {
    const p = userProject();
    const file = path.join(p, '.codex/hooks.json');
    writeFile(file, content);
    assert.match(install(p, dir).skipped.join(), /invalid/);
    assert.match(syncLocal(p).skipped.join(), /invalid/);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  }
});

test('uninstall finishes and keeps a wrong-shape hooks file with a recorded hook', async () => {
  const { dir } = await buildRelease(builderProject());
  for (const content of ['null', '{"hooks":{"PreToolUse":{}}}']) {
    const p = userProject();
    install(p, dir);
    const local = statePath(p, 'local.json');
    const recorded = readJson(local);
    recorded.entries.push({ file: '.codex/hooks.json', kind: 'codex-hook', command: 'old', created: false });
    writeJson(local, recorded);
    writeFile(path.join(p, '.codex/hooks.json'), content);
    assert.deepEqual(uninstall(p).kept, ['.codex/hooks.json']);
    assert.equal(fs.existsSync(statePath(p, 'local.json')), false);
    assert.ok(fs.existsSync(statePath(p, 'releases')), 'the saved releases stay');
    assert.equal(fs.readFileSync(path.join(p, '.codex/hooks.json'), 'utf8'), content);
  }
});

test('changing source.path at the same commit is not treated as tampering', async () => {
  const dir = builderProject();
  await lockProject(dir);
  const m = readJson(path.join(dir, 'harness.json'));
  m.components.up.source.path = 'skills/up-skill';
  m.components.up.kind = 'plugin';
  writeJson(path.join(dir, 'harness.json'), m);
  const { lock } = await lockProject(dir);
  assert.equal(lock.components.up.source.path, 'skills/up-skill');
});

test('a recorded hook survives a malformed hooks file until it can be removed', async () => {
  const { dir } = await buildRelease(builderProject());
  const p = userProject();
  install(p, dir);
  const file = path.join(p, '.codex/hooks.json');
  const local = statePath(p, 'local.json');
  const recorded = readJson(local);
  recorded.entries.push({ file: '.codex/hooks.json', kind: 'codex-hook', command: 'old', created: false });
  writeJson(local, recorded);
  writeFile(file, '{invalid');
  syncLocal(p);
  assert.ok(readJson(local).entries.some((e) => e.command === 'old'));
  writeJson(file, { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'old' }] }] } });
  syncLocal(p);
  assert.equal(readJson(local).entries.some((e) => e.command === 'old'), false);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /"old"/);
});

test('malformed hook entries are skipped with an existing recorded hook', async () => {
  const { dir } = await buildRelease(builderProject());
  for (const content of ['{"hooks":{"PreToolUse":[null]}}', '{"hooks":{"PreToolUse":[{"hooks":[null]}]}}', '{"hooks":{"PreToolUse":[{"hooks":{}}]}}']) {
    const p = userProject();
    const { id } = install(p, dir);
    const file = path.join(p, '.codex/hooks.json');
    writeFile(file, content);
    const local = statePath(p, 'local.json');
    const recorded = readJson(local);
    recorded.entries.push({ file: '.codex/hooks.json', kind: 'codex-hook', command: 'old', created: false });
    writeJson(local, recorded);
    assert.match(activate(p, id).skipped.join(), /invalid/);
    writeJson(local, recorded);
    assert.match(syncLocal(p).skipped.join(), /invalid/);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  }
});

test('uninstall counts pending-only files', () => {
  const p = userProject();
  const file = '.agents/skills/a/SKILL.md';
  writeFile(path.join(p, file), 'pending');
  const hash = hashFile(path.join(p, file));
  writeJson(statePath(p, 'pending.json'), { files: { [file]: [hash] } });
  assert.equal(uninstall(p).removed, 1);
});

test('switching targets retains pending hashes before copy', async () => {
  const b = builderProject();
  const a = await buildRelease(b);
  writeFile(path.join(b, 'mine/my-skill/SKILL.md'), 'changed');
  const manifest = readJson(path.join(b, 'harness.json'));
  manifest.version = '1.0.1';
  writeJson(path.join(b, 'harness.json'), manifest);
  const next = await buildRelease(b);
  const p = userProject();
  install(p, a.dir, { activateNow: false });
  install(p, next.dir, { activateNow: false });
  const copy = fs.copyFileSync;
  try {
    let count = 0;
    fs.copyFileSync = (...args) => { if (++count === 2) throw new Error('crash A'); return copy(...args); };
    assert.throws(() => activate(p, a.id), /crash A/);
    fs.copyFileSync = () => { throw new Error('crash B'); };
    assert.throws(() => activate(p, next.id), /crash B/);
  } finally { fs.copyFileSync = copy; }
  assert.ok(uninstall(p).removed > 0);
});

test('own release prepares one version and remains current after its inputs are committed', async () => {
  const own = path.join(tmp, 'own-source');
  fs.mkdirSync(own);
  for (const name of ['bin', 'src', 'components', 'profiles', 'model-sets', 'docs', 'package.json', 'LICENSE']) {
    fs.cpSync(path.join(repoRoot, name), path.join(own, name), { recursive: true });
  }
  writeJson(path.join(own, 'package-lock.json'), { name: 'hornbook', version: '0.8.0', lockfileVersion: 3, packages: { '': { name: 'hornbook', version: '0.8.0' } } });
  writeFile(path.join(own, 'mine/skill/SKILL.md'), '---\nname: skill\ndescription: test\n---\ntest\n');
  writeJson(path.join(own, 'harness.json'), { name: 'hornbook', version: '1.2.3', agents: ['codex'], checks: { ok: 'node -e 0' }, components: { mine: { kind: 'skills', source: { type: 'local', path: 'mine' } }, policy: { kind: 'policy', source: { type: 'local', path: 'components/policy' } } } });
  sh(own, 'init', '-q', '-b', 'main');
  sh(own, 'config', 'user.email', 't@t'); sh(own, 'config', 'user.name', 't');
  sh(own, 'add', '.'); sh(own, 'commit', '-qm', 'initial');
  writeFile(path.join(own, 'components/policy/new-rule.md'), 'new source before candidate\n');
  const { buildRelease: build } = await import(new URL(`file://${own}/src/build.mjs`));
  const { upgrade } = await import(new URL(`file://${own}/src/upgrade.mjs`));
  const built = await build(own);
  const release = readJson(path.join(built.dir, 'release.json'));
  assert.equal(release.version, '1.2.3');
  assert.equal(release.builder.version, '1.2.3');
  assert.equal(readJson(path.join(own, 'package.json')).version, '1.2.3');
  assert.equal(readJson(path.join(own, 'package-lock.json')).packages[''].version, '1.2.3');
  assert.match(fs.readFileSync(path.join(own, 'docs/guide.md'), 'utf8'), /^Applies to builder 1\.2\.3\.$/m);
  assert.match(fs.readFileSync(path.join(built.dir, 'skills/hb-guide/guide.md'), 'utf8'), /^Applies to builder 1\.2\.3\.$/m);
  assert.match(execFileSync(process.execPath, [path.join(own, 'bin/hb.mjs'), '--version'], { cwd: own, encoding: 'utf8', windowsHide: true }), /^hb 1\.2\.3 /);
  const { importHost } = await import(new URL(`file://${own}/src/host.mjs`));
  const host = importHost(own, release.builder);
  assert.equal(readJson(path.join(host, 'package.json')).version, '1.2.3');
  const { install: installOwn } = await import(new URL(`file://${own}/src/project.mjs`));
  installOwn(own, built.dir);
  sh(own, 'add', '.'); sh(own, 'commit', '-qm', 'activate');
  const doctorCli = spawnSync(process.execPath, [path.join(own, 'bin/hb.mjs'), 'doctor', '--all', '--project', own], { cwd: own, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: path.join(tmp, 'hb-home') } });
  assert.match(doctorCli.stdout, /versions:.*; the same/);
  const before = snapshot(own, ['harness.json', 'package.json', 'package-lock.json']);
  const result = await upgrade(own, { locked: true, bump: 'patch', validate: () => { throw new Error('unexpected validation'); } });
  assert.equal(result.upToDate, true);
  assert.deepEqual(snapshot(own, Object.keys(before)), before);
  fs.appendFileSync(path.join(own, 'docs/guide.md'), '\nA new guide.\n');
  const guideBeforeFailure = fs.readFileSync(path.join(own, 'docs/guide.md'), 'utf8');
  const failed = await upgrade(own, { locked: true, bump: 'patch', validate: () => ({ ok: false, results: [{ ok: false }] }) });
  assert.equal(failed.activated, false);
  assert.equal(failed.release, 'hornbook-1.2.4');
  assert.equal(readActive(own).release, 'hornbook-1.2.3');
  assert.deepEqual(snapshot(own, Object.keys(before)), before);
  assert.equal(fs.readFileSync(path.join(own, 'docs/guide.md'), 'utf8'), guideBeforeFailure);
  const candidate = readJson(statePath(own, 'build/hornbook-1.2.4/release.json'));
  assert.equal(candidate.builder.version, '1.2.4');
  const updated = await upgrade(own, { locked: true, bump: 'patch', validate: () => ({ ok: true, results: [] }) });
  assert.equal(updated.activated, true);
  assert.equal(readActive(own).release, 'hornbook-1.2.4');
  assert.equal(readJson(path.join(own, 'package.json')).version, '1.2.4');
  const savedAfterUpdate = snapshot(own, ['harness.json', 'package.json', 'package-lock.json']);
  fs.appendFileSync(path.join(own, '.agents/skills/skill/SKILL.md'), '\nuser edit\n');
  fs.appendFileSync(path.join(own, 'docs/guide.md'), '\nAnother guide edit.\n');
  await assert.rejects(upgrade(own, { locked: true, bump: 'patch', validate: () => ({ ok: true, results: [] }) }), /edited|collision|changed/i);
  assert.equal(readActive(own).release, 'hornbook-1.2.4');
  assert.deepEqual(snapshot(own, Object.keys(savedAfterUpdate)), savedAfterUpdate);
  assert.match(fs.readFileSync(path.join(own, '.agents/skills/skill/SKILL.md'), 'utf8'), /user edit/);
  const downstream = builderProject({}, own);
  const packageBefore = fs.readFileSync(path.join(own, 'package.json'), 'utf8');
  const { releaseGate } = await import(new URL(`file://${own}/src/session.mjs`));
  const { builderIdentity, compareHb } = await import(new URL(`file://${own}/src/identity.mjs`));
  const legacy = { version: '1.2.4', fingerprint: builderIdentity().fingerprint };
  assert.equal(compareHb(builderIdentity(), legacy), 'unknown');
  const old = { release: 'fixture-1.0.0', builder: release.builder };
  const behind = releaseGate({ project: downstream, active: old, cmd: 'run', me: builderIdentity(), env: {}, terminal: () => false });
  assert.equal(behind.refuse, undefined);
  assert.match(behind.lines.join('\n'), /a newer hb is available/);
  const downstreamResult = await upgrade(downstream, { bump: 'patch', validate: () => ({ ok: true, results: [] }) });
  assert.equal(downstreamResult.release, 'fixture-1.0.1');
  assert.equal(readActive(downstream).builder.version, '1.2.4');
  assert.equal(fs.readFileSync(path.join(own, 'package.json'), 'utf8'), packageBefore);
  assert.equal(releaseGate({ project: downstream, active: readActive(downstream), cmd: 'run', me: builderIdentity(), env: {} }).state, 'current');
});

test('upgrade removes obsolete owned DS files and preserves preexisting and external skills', async () => {
  const b = builderProject({ ds: { kind: 'skills', source: { type: 'local', path: 'old-ds' }, reuse: 'none' } });
  for (const name of ['ds-owned', 'ds-personal']) writeFile(path.join(b, `old-ds/${name}/SKILL.md`), `${name}\n`);
  const old = await buildRelease(b);
  const p = userProject();
  const personal = path.join(p, '.agents/skills/ds-personal/SKILL.md');
  const external = path.join(process.env.HB_HOME, '.agents/skills/ds-owned/SKILL.md');
  writeFile(personal, 'ds-personal\n');
  writeFile(external, 'external\n');
  install(p, old.dir);
  assert.ok(fs.existsSync(path.join(p, '.agents/skills/ds-owned/SKILL.md')));
  const manifest = readJson(path.join(b, 'harness.json'));
  delete manifest.components.ds;
  writeJson(path.join(b, 'harness.json'), manifest);
  const next = await buildRelease(b, { bump: 'patch' });
  install(p, next.dir);
  assert.equal(fs.existsSync(path.join(p, '.agents/skills/ds-owned/SKILL.md')), false);
  assert.equal(fs.readFileSync(personal, 'utf8'), 'ds-personal\n');
  assert.equal(fs.readFileSync(external, 'utf8'), 'external\n');
});

for (const shape of ['folder', 'file', 'broken link']) {
  test(`a ${shape} in place of a release or one of its files gets a working repair step`, async (t) => {
    const b = builderProject(), rel = await buildRelease(b);
    install(b, rel.dir);
    const dest = statePath(b, 'releases', rel.id);
    sh(b, 'init', '-q');
    sh(b, 'add', '-f', '--', path.relative(b, dest));
    sh(b, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'release');
    if (shape === 'folder') {
      const file = path.join(dest, 'policy.md');
      fs.rmSync(file);
      fs.mkdirSync(file);
    } else {
      fs.rmSync(dest, { recursive: true });
      if (shape === 'file') writeFile(dest, 'mine');
      else {
        try { fs.symlinkSync('absent', dest, 'dir'); }
        catch (e) { if (e.code === 'EPERM') return t.skip('no permission for a symbolic link'); throw e; }
      }
    }
    const doctor = spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), 'doctor', '--project', b], { encoding: 'utf8', windowsHide: true });
    assert.doesNotMatch(doctor.stdout + doctor.stderr, /rebuilt successfully|put back from|EEXIST|ENOTDIR|EISDIR/);
    assert.match(doctor.stdout, /next: .*run git restore /, doctor.stdout + doctor.stderr);
    await assert.rejects(recoverRelease(b), (e) => {
      assert.doesNotMatch(e.message, /EEXIST|ENOTDIR|EISDIR/);
      const step = /next: .*run (git restore [^;,\n]+)/.exec(e.message);
      assert.ok(step, e.message);
      if (shape === 'file') assert.equal(fs.readFileSync(dest, 'utf8'), 'mine');
      sh(b, ...step[1].split(' ').slice(1));
      return true;
    });
    forgetWhole();
    assert.equal(readRelease(b, rel.id).release.content, readActive(b).content);
  });
}

test('without a saved copy or a working rebuild the only remaining files must stay', async () => {
  const b = builderProject(), rel = await buildRelease(b);
  install(b, rel.dir);
  sh(b, 'init', '-q');
  const dest = statePath(b, 'releases', rel.id);
  fs.rmSync(path.join(dest, 'policy.md'));
  fs.renameSync(path.join(b, 'mine'), path.join(b, 'held'));
  const before = folderState(dest);
  const check = (text) => {
    assert.doesNotMatch(text, /git clean|git rm|builds it again|hb apply/);
    assert.match(text, /keep .*restore .*original .*move .*aside.*then hb doctor again/i);
    assert.deepEqual(folderState(dest), before);
  };
  await assert.rejects(recoverRelease(b), (e) => { check(e.message); return true; });
  const result = spawnSync(process.execPath, [path.join(repoRoot, 'bin/hb.mjs'), 'doctor', '--project', b], { encoding: 'utf8', windowsHide: true });
  check(result.stdout.split('\n').find((line) => line.startsWith('next: ') && line.includes(rel.id)) ?? result.stdout);
  fs.renameSync(path.join(b, 'held'), path.join(b, 'mine'));
  fs.renameSync(dest, path.join(b, 'original'));
  assert.equal(await recoverRelease(b), true);
  assert.equal(readRelease(b, rel.id).release.content, readActive(b).content);
  assert.deepEqual(folderState(path.join(b, 'original')), before);
});
